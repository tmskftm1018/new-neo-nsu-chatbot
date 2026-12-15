import type { Investigation } from "./investigation.ts";
import { htmlText, htmlVersion, type TableLine, type TableRow } from "./html-tables.ts";
import { sourceOf,uniqueChunks,rerankChunks } from "./context-chunks.ts";
import { coverAspects } from "./question-plan.ts";
import { rankPassages } from "./retrieval.ts";
import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { runDocumentWorker } from "./document-runner.ts";
import { workStudyApplicationTitle } from "./work-study-scope.ts";
import { createWriteStream } from "node:fs";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { load, loadBuffer } from "cheerio";
import ipaddr from "ipaddr.js";
import { safeWebUrl, normalized } from "../../lib/verification.ts";
import { campusSourceTier as sourceTier } from "./campus-source-policy.ts";
import type { Evidence, EvidenceRef, PdfOcrField } from "./contracts.ts";
import type { AdmissionDocumentDate, AdmissionDocumentRow, AdmissionOnlineDates, AdmissionOnlineRow, AdmissionSelectionDate,
  AdmissionSelectionRow, AdmissionTable } from "./admission-schedule.ts";
import type { HangulIssue, HangulText } from "./hangul-text.ts";
import { isStructuredFile } from "./notice-attachment-result.ts";

const MB = 1024 * 1024;
const MAX_PDF = 8 * MB;
const publicPolicy = { maxBytes: MAX_PDF, mime: "text/html,application/pdf,text/plain,*/*" };
const brief = (text: string) => text.replace(/\s+/g, " ").trim();
const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString() === "%PDF-";
const attachmentFile = /\.(?:pdf|hwp[x]?|docx|xlsx)(?:[?#\s)]|$)/i;
const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const workerDirectory = new URL(import.meta.url.endsWith(".ts") ? "../build/" : "./", import.meta.url);
export const documentWorkers = {
  pdf: new URL("pdf-worker.mjs", workerDirectory),
  hangul: new URL("hangul-worker.mjs", workerDirectory),
  image: new URL("campus-ocr-worker.mjs", workerDirectory),
};

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(pngHeader)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return undefined;
}

export type Passage = { tableRows?: TableLine[]; tableRow?: TableRow; tableHeader?:string; id: string; title: string; text: string; url?: string; publisherUrl?: string; fileName?: string; page?: number;
  locator?: string; externalPdf?: boolean; kind: Evidence["kind"]; extraction?: Evidence["extraction"]; ocrDeadlineLines?: string[];
  pdfOcrField?: PdfOcrField; postedAt?: string; modifiedAt?: string; board?: string; admissionOnlineDates?: AdmissionOnlineDates;
  admissionDocumentDate?: AdmissionDocumentDate; admissionSelectionDate?: AdmissionSelectionDate };
export type DocLink = { id: string; kind: "page"; url: string; label: string; publisherUrl: string };
export type Bundle = {
  htmlVersion?: number;
  url: string; title: string; passages: Passage[]; links: DocLink[]; notices: string[];
  admissionPdfUrl?: string; pdfFieldScanSkipped?: boolean; pdfPageCount?: number; pdfScannedPages?: number; pdfReadIssue?: "limit" | "decode-failed"; hangulReadIssue?: HangulIssue;
};
export type Reader = {
  // A short-lived callback for a single unambiguous public notice. Never
  // install it on the shared reader or on attachment-specific searches.
  acceptsBody?: (bundle:Bundle)=>Promise<boolean>;
  read(url: string, title: string, signal: AbortSignal, permit?: (address: string) => boolean, pdfTextOnly?: boolean): Promise<Bundle | null>;
  localPdf(name: string, data: ArrayBuffer, signal: AbortSignal): Promise<Passage[]>;
  image(url: string, signal: AbortSignal, maxBytes?: number): Promise<string | undefined>;
};

function publicUrl(value: string) {
  const checked = safeWebUrl(value);
  if (!checked || sourceTier(checked) === "excluded") return null;
  const url = new URL(checked);
  const host = url.hostname.replace(/\.$/, "");
  if (ipaddr.isValid(host) || /\.(localhost|internal|local|lan|test|invalid|example)$/.test(host) || url.port) return null;
  return url;
}

async function startRequest(url: URL, signal: AbortSignal, mime: string) {
  const addresses = await lookup(url.hostname, { all: true });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(item => ipaddr.process(item.address).range() !== "unicast")) throw new Error("Not a public site");
  const target = addresses[0];
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const outgoing = request(url, {
      agent: false,
      lookup: (_host, options, done) => options.all ? done(null, [target]) : done(null, target.address, target.family),
      signal,
      headers: { Accept: mime, "User-Agent": "ContextLens/0.1 (public document reader)" },
    }, resolve);
    outgoing.once("error", reject);
    outgoing.end();
  });
}

async function readPublic(address: string, signal: AbortSignal, policy = publicPolicy, permit?: (address: string) => boolean) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  let url = publicUrl(address);
  for (let count = 0; url && count < 4; count++) {
    if (permit && !permit(url.href)) return null;
    const response = await startRequest(url, deadline, policy.mime);
    const status = response.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
      response.destroy();
      url = publicUrl(new URL(response.headers.location, url).href);
      continue;
    }
    if (status !== 200 || Number(response.headers["content-length"]) > policy.maxBytes) {
      response.destroy();
      return null;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > policy.maxBytes) { response.destroy(); return null; }
      chunks.push(chunk);
    }
    return { url: url.href, bytes: Buffer.concat(chunks), type: response.headers["content-type"] ?? "", disposition: response.headers["content-disposition"] ?? "" };
  }
  return null;
}

export async function publicPdf(address: string, signal: AbortSignal) {
  const response = await readPublic(address, signal);
  return response && isPdf(response.bytes) ? Uint8Array.from(response.bytes) : undefined;
}

export async function publicHtml(address: string, signal: AbortSignal, permit?: (address:string)=>boolean) {
  const page = await readPublic(address, signal, { maxBytes: 2 * MB, mime: "text/html,application/xhtml+xml" },permit);
  if (!page || !/html/i.test(page.type)) return null;
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(page.type)?.[1];
  return { url: page.url, html: loadBuffer(page.bytes, { encoding: { transportLayerEncodingLabel: charset } }).html() };
}

function fileName(url: string, label: string, disposition: string) {
  const encoded = /(filename\*=UTF-8''([^;]+)|filename="([^"\r\n]+)"|filename=([^;\r\n]+))/i.exec(disposition);
  const path = new URL(url).pathname.split("/").at(-1) ?? "";
  const name = encoded?.[2] || encoded?.[3] || encoded?.[4] || (/\.(?:pdf|hwpx?|docx|xlsx)$/i.test(path) ? path : label || "첨부 문서.pdf");
  try { return decodeURIComponent(name).replace(/[\/\\]/g, "_").slice(0, 180); }
  catch { return name.slice(0, 180); }
}

type PdfPageText = { page: number; text: string; ocr?: boolean; pdfOcrField?: PdfOcrField; admissionOnlineRow?: AdmissionOnlineRow;
  admissionDocumentRow?: AdmissionDocumentRow; admissionSelectionRow?: AdmissionSelectionRow };
type PdfText = { pages: PdfPageText[]; pageCount?: number; scannedPages?: number; limited?: boolean };

async function pdfPages(bytes: Uint8Array, signal: AbortSignal, textOnly = false): Promise<PdfText> {
  const input = Uint8Array.from(bytes).buffer;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(25_000)]);
  deadline.throwIfAborted();
  return runDocumentWorker<PdfText>(documentWorkers.pdf, {
    workerData: textOnly ? { textOnly: input } : input, transferList: [input], resourceLimits: { maxOldGenerationSizeMb: 192 }
  }, deadline);
}

export async function readAdmissionsPdf(address: string, title: string, publisherUrl: string, pages: number[], signal: AbortSignal, admissionTable?: AdmissionTable) {
  const url = publicUrl(address);
  if (!url || url.origin !== "https://www.namseoul.net" || url.pathname !== "/file/pdfDown.pdf") return [];
  const selected = [...new Set(pages)].filter(page => Number.isSafeInteger(page) && page > 0 && page <= 180).slice(0, 12);
  if (!selected.length) return [];
  const maxBytes = 112 * MB;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(48_000)]);
  const temporary = await mkdtemp(join(tmpdir(), "nsu-admissions-"));
  const file = join(temporary, "guide.pdf");
  try {
    const response = await startRequest(url, deadline, "application/pdf,*/*");
    const expected = Number(response.headers["content-length"]);
    if (response.statusCode !== 200 || expected > maxBytes || !/pdf/i.test(response.headers["content-type"] ?? "")) {
      response.destroy();
      return [];
    }
    let length = 0;
    await pipeline(response, new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        length += chunk.length;
        if (length > maxBytes) callback(new Error("Admission guide exceeded the size limit"));
        else callback(null, chunk);
      },
    }), createWriteStream(file, { flags: "wx", mode: 0o600 }), { signal: deadline });
    deadline.throwIfAborted();
    const result = await runDocumentWorker<PdfText>(documentWorkers.pdf, {
      workerData: { file, length, pages: selected, admissionTable }, resourceLimits: { maxOldGenerationSizeMb: 192 }
    }, deadline);
    return pdfPassages(result.pages, { title, url: url.href, publisherUrl, fileName: title + ".pdf", kind: "official", externalPdf: true });
  } catch { signal.throwIfAborted(); return []; }
  finally {
    await unlink(file).catch(() => undefined);
    await rmdir(temporary).catch(() => undefined);
  }
}

// Prefer full sentences/list rows and retain overlap for a split table or qualifier.
// Page/locator boundaries are never crossed. Preserve an exact substring for citation.
export function splitPassages(value: string, data: Omit<Passage, "id" | "text">) {
  const text = brief(value);
  const passages: Passage[] = [];
  const max = 1250;
  let offset = 0;
  while (offset < text.length && passages.length < 64) {
    let end = Math.min(text.length, offset + max);
    if (end < text.length) {
      const tail = text.slice(offset + 840, end);
      const boundary = [...tail.matchAll(/[.!?。]\s+|\s+(?=[•※■▶◆□○●]|\d{1,2}[.)]\s)/g)].at(-1);
      const cut = boundary ? boundary.index + boundary[0].length : tail.lastIndexOf(" ");
      if (cut > 0) end = offset + 840 + cut;
      if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
    }
    passages.push({ ...data, id: "", text: text.slice(offset,end).trim() });
    if (end === text.length) break;
    const overlap = text.slice(end - 240, end - 145);
    const index = overlap.search(/(?<=[.!?])\s|\s(?=[•※■▶◆□○●])/);
    offset = end - 240 + (index < 0 ? 30 : index + 1);
    if (/[\uDC00-\uDFFF]/.test(text[offset])) offset--;
  }
  return passages;
}

export function userPassages(text: string, title: string) { return splitPassages(text, { title, kind: "user" }); }

function pdfPassages(pages: PdfPageText[], source: Omit<Passage, "id" | "text">) {
  return pages.flatMap(({ page, text, ocr, pdfOcrField, admissionOnlineRow, admissionDocumentRow, admissionSelectionRow }) => splitPassages(text, {
    ...source, page, extraction: ocr ? "ocr" : undefined, pdfOcrField, admissionOnlineDates: admissionOnlineRow?.dates,
    admissionDocumentDate: admissionDocumentRow?.date,
    admissionSelectionDate: admissionSelectionRow?.date,
  }));
}

async function readStructured(bytes: Buffer, signal: AbortSignal, name: string): Promise<HangulText> {
  const timeout = AbortSignal.timeout(10_000);
  const deadline = AbortSignal.any([signal, timeout]);
  deadline.throwIfAborted();
  const input = Uint8Array.from(bytes);
  return runDocumentWorker<HangulText>(documentWorkers.hangul, {
    workerData: {input, type: name.match(/\.(docx|xlsx)(?:$|[?#\s)])/i)?.[1].toLowerCase()}, transferList: [input.buffer], resourceLimits: { maxOldGenerationSizeMb: 160 },
  }, deadline).catch((): HangulText => {
    signal.throwIfAborted();
    return { blocks: [], issue: timeout.aborted ? "limit" : "unavailable" };
  });
}

async function appendStructured(bundle: Bundle, file: { url: string; bytes: Buffer }, name: string, kind: Evidence["kind"], signal: AbortSignal, publisherUrl?: string) {
  if (/^\s*(?:<!doctype\s+html|<html\b|<script\b)/i.test(file.bytes.subarray(0,256).toString("utf8").replace(/^\uFEFF/, ""))) {
    bundle.notices.push(name + " · 학교가 첨부 파일 대신 안내 화면을 반환했어요. 게시글에서 첨부를 직접 확인해 주세요.");
    return "unavailable" as const;
  }
  const { blocks, issue } = await readStructured(file.bytes, signal, name);
  bundle.passages.push(...blocks.flatMap(({ text, locator }) =>
    splitPassages(text, { title: bundle.title, url: file.url, publisherUrl, fileName: name, kind, locator })));
  if (!blocks.length || issue) {
    const message = issue === "protected" ? "보호된 문서라 본문을 읽지 못했어요. 게시글의 첨부파일을 확인해 주세요." : issue === "limit" ? "일부 내용을 읽지 못했어요." : "문서 본문 미확인";
    bundle.notices.push(name + " · " + message);
  }
  return issue;
}

// Per-notice only. NSU can serve the same image inline and as a separate attachment.
export type ImageReadings = Map<string, { text: string; confirmed: string[] }>;
export async function recognizeOfficialImage(reader: Reader, imageUrl: string, publisherUrl: string, title: string, fileName: string, signal: AbortSignal, readings?: ImageReadings) {
  const checkStudentApplication = workStudyApplicationTitle(title);
  const checkDeadlines = /연장/.test(title);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(checkDeadlines || checkStudentApplication ? 22_000 : 13_000)]);
  const image = await reader.image(imageUrl, deadline, 3 * MB);
  const encoded = image?.match(/^data:image\/(?:jpeg|png|webp);base64,([a-z\d+/=]+)$/i)?.[1];
  if (!encoded) return [];
  deadline.throwIfAborted();
  const bytes = Buffer.from(encoded, "base64");
  const key = createHash("sha256").update(bytes).digest("hex");
  const passages = ({text, confirmed}: {text:string; confirmed:string[]}) =>
    splitPassages(text, { title, fileName, url: imageUrl, publisherUrl, kind: "official", extraction: "ocr" })
      .map(passage => ({ ...passage, ocrDeadlineLines: confirmed.filter(line => passage.text.includes(line)) }));
  const cached = readings?.get(key);
  if (cached) return passages(cached);
  const result = await runDocumentWorker<{ text:string; confirmed:string[] }>(documentWorkers.image, {
    workerData: { bytes, checkDeadlines, checkStudentApplication }, resourceLimits: { maxOldGenerationSizeMb: 192 }
  },deadline);
  if (result.text) readings?.set(key, result);
  return passages(result);
}

export function shouldReadPoster(bundle: Bundle) {
  const caption = bundle.passages.map(p => p.text).join(" ").trim();
  return caption.length <= 120 || (caption.length <= 480 && /포스터|이미지|그림|아래\s*참[고조]/.test(caption));
}

function htmlPassages(body: ReturnType<typeof htmlText>, data: Omit<Passage,"id"|"text">) {
  const { text, lines } = body;
  if (!lines.length) return splitPassages(text, data);
  const result: Passage[] = [];
  // Keep complete rows together even where the ordinary text splitter
  // would cut across a row. Short pages still retain the whole parent.
  let start = 0;
  while (start < text.length && result.length < 64) {
    let end = Math.min(start + 1250, text.length);
    const crossing = lines.find(l => l.start < end && l.start + l.text.length > end);
    if (crossing) end = crossing.start;
    else if (end < text.length && text[end] !== " ") {
      const boundary = text.lastIndexOf(" ", end);
      if (boundary > start + 840 && !lines.some(l => l.start < boundary && l.start + l.text.length > boundary)) end = boundary;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    const tableRows = lines.filter(l => l.start >= start && l.start < end).map(l => ({...l, start:l.start-start}));
    result.push({ ...data, id:"", text:text.slice(start,end).trimEnd(), ...(tableRows.length ? {tableRows} : {}) });
    start = text[end] === " " ? end + 1 : end;
  }
  return result;
}

export function officialBody(html: string, title: string, url: string): Bundle {
  const $ = load(html);
  $("script, style, noscript, template, svg, iframe, [hidden], [aria-hidden=true]").remove();
  const links: DocLink[] = $("a[href]").toArray().flatMap(element => {
    try {
      const label = brief($(element).text());
      const target = publicUrl(new URL($(element).attr("href") ?? "", url).href);
      return label && target && target.href !== url ? [{ id: "", kind: "page", url: target.href, label, publisherUrl: url }] : [];
    } catch { return []; }
  });
  const passages = htmlPassages(htmlText($, $("body")), { title, url, kind: "official" });
  return { title, url, passages, links, notices: [], htmlVersion };
}

export const reader: Reader = {
  async read(address, label, signal, permit, pdfTextOnly) {
    try {
      const main = await readPublic(address, signal, publicPolicy, permit);
      if (!main) return null;
      const kind = sourceTier(main.url) === "institutional" ? "official" : "source";
      const bundle: Bundle = { title: label || new URL(main.url).hostname, url: main.url, links: [], passages: [], notices: [] };
      if (isPdf(main.bytes)) {
        const name = fileName(main.url, label, main.disposition);
        const { pages, pageCount, scannedPages, limited } = await pdfPages(main.bytes, signal, pdfTextOnly);
        bundle.pdfPageCount = pageCount;
        bundle.pdfScannedPages = scannedPages;
        if(pdfTextOnly && scannedPages) bundle.pdfFieldScanSkipped=true;
        bundle.pdfReadIssue = limited ? "limit" : pageCount === undefined ? "decode-failed" : undefined;
        bundle.passages = pdfPassages(pages, { title: bundle.title, url: main.url, kind, fileName: name });
        if (!bundle.passages.length) bundle.notices.push(`${name} · 본문 미확인`);
        return bundle;
      }
      const name = fileName(main.url, label, main.disposition);
      if (isStructuredFile(name) || isStructuredFile(label)) {
        bundle.hangulReadIssue = await appendStructured(bundle, main, isStructuredFile(label) ? label : name, kind, signal);
        return bundle;
      }
      if (!/html|text|xhtml/i.test(main.type)) return null;
      const $ = loadBuffer(main.bytes, { encoding: { transportLayerEncodingLabel: /charset\s*=\s*["']?([^;"'\s]+)/i.exec(main.type)?.[1] } });
      $("script, style, noscript, template, svg, iframe, nav, [role=navigation], [hidden], [aria-hidden=true]").remove();
      const documentTitle = [$("meta[property='og:title']").attr("content"), $("title").first().text(), $("h1").first().text()]
        .map(value => brief(value ?? "")).find(Boolean)?.slice(0, 200);
      bundle.title = documentTitle ?? bundle.title;
      // Some service sites put an unrelated department directory before the
      // actual article. Prefer the named article container even if it is short.
      const article = $("#userSub, #contentUser .sub_layout_user, .board-view, .board_view").filter((_, element) => $(element).text().trim().length > 20).first();
      const root = article.length ? article : $("main, article, [role=main], #contents, #content, .board-view, .board_view").filter((_, element) => $(element).text().trim().length > 160).first();
      const body = root.length ? root : $("body");
      const content = { title: bundle.title, url: main.url, kind } as const;
      bundle.passages = htmlPassages(htmlText($, body, documentTitle), content);
      bundle.htmlVersion = htmlVersion;
      if (root.length) bundle.passages.push(...splitPassages($("footer").text(), content));
      const seen = new Set<string>();
      const attachments: { url: string; label: string; score: number }[] = [];
      const anchors = root.length ? [...root.find("a[href]").toArray(), ...$("a[href]").toArray()] : $("a[href]").toArray();
      for (const anchor of anchors.slice(0, 1600)) {
        const href = $(anchor).attr("href");
        if (!href || href.startsWith("#")) continue;
        let link: URL | null;
        try { link = publicUrl(new URL(href, main.url).href); } catch { continue; }
        if (!link || link.href === main.url || seen.has(link.href)) continue;
        seen.add(link.href);
        const caption = brief($(anchor).text() || $(anchor).attr("title") || $(anchor).find("img").attr("alt") || "");
        const labelIsPdf = /\.pdf(?:[\s)]|$)/i.test(caption);
        const pathIsPdf = /\.pdf$/i.test(link.pathname);
        const downloadTarget = /(?:^|\/)(?:download|filedown|filedownload)(?:[./]|$)/i.test(link.pathname) || /(?:mode|action|command)=download|(?:attachNo|fileDown)=/i.test(link.search);
        const score = (labelIsPdf || pathIsPdf || isStructuredFile(caption) || isStructuredFile(link.pathname) ? 8 : 0) + (downloadTarget || $(anchor).attr("download") !== undefined ? 4 : 0) + (attachmentFile.test(caption) ? 1 : 0);
        if (score >= 4 && (!permit || permit(link.href))) attachments.push({ url: link.href, label: caption, score });
        if (caption) bundle.links.push({ id: "", kind: "page", url: link.href, label: caption.slice(0, 170), publisherUrl: main.url });
      }
      for (const attachment of attachments.sort((a, b) => b.score - a.score).slice(0, permit ? 1 : 3)) {
        try {
          const file = await readPublic(attachment.url, signal, publicPolicy, permit);
          const attachmentKind = file && sourceTier(file.url) === "institutional" ? kind : "source";
          if (file && !isPdf(file.bytes)) {
            const name = fileName(file.url, attachment.label, file.disposition);
            if (isStructuredFile(name)) {
              await appendStructured(bundle, file, name, attachmentKind, signal, main.url);
              continue;
            }
          }
          if (!file || !isPdf(file.bytes)) {
            if (/첨부|붙임|요강|attachment|\.hwp[x]?(?:\s|$)|\.pdf(?:\s|$)/i.test(`${attachment.label} ${attachment.url}`)) bundle.notices.push(`${attachment.label || "첨부 자료"} · 본문 미확인`);
            continue;
          }
          const name = fileName(file.url, attachment.label, file.disposition);
          const { pages } = await pdfPages(file.bytes, signal);
          const passages = pdfPassages(pages, { title: bundle.title, url: file.url, publisherUrl: main.url, kind: attachmentKind, fileName: name });
          bundle.passages.push(...passages);
          if (!passages.length) bundle.notices.push(`${name} · 본문 미확인`);
        } catch { signal.throwIfAborted(); bundle.notices.push(`${attachment.label || "첨부 자료"} · 본문 미확인`); }
      }
      return bundle;
    } catch { signal.throwIfAborted(); return null; }
  },
  async localPdf(name, data, signal) {
    if (!isPdf(Buffer.from(data))) return [];
    const { pages } = await pdfPages(new Uint8Array(data), signal);
    return pdfPassages(pages, { title: name, fileName: name, kind: "user" });
  },
  async image(url, signal, maxBytes = 1_200_000) {
    try {
      const response = await readPublic(url, signal, { maxBytes, mime: "image/jpeg,image/png,image/webp,*/*" });
      const type = response ? imageType(response.bytes) : undefined;
      if (!response || !type) return undefined;
      return `data:${type};base64,${response.bytes.toString("base64")}`;
    } catch { signal.throwIfAborted(); return undefined; }
  },
};

export function selectContext(bundles: Bundle[], extra: Passage[], terms: string, limit = 20, additionalTerms = "신청 대상 마감 접수 기간 자격 개인 참가 제출 주최 주관 공고 application deadline eligibility") {
  const local = rankPassages(extra,terms,additionalTerms).slice(0,Math.min(4,limit));
  const unique = uniqueChunks(bundles.flatMap(b=>b.passages));
  const chosen = coverAspects(rankPassages(unique,terms,additionalTerms),terms,limit-local.length).concat(local);
  return asContext(bundles,chosen);
}

export async function researchContext(bundles:Bundle[],extra:Passage[],terms:string,limit:number,hints:string,run?:Investigation) {
  const local = rankPassages(extra,terms,hints).slice(0,Math.min(4,limit));
  const chunks=uniqueChunks(bundles.flatMap(b=>b.passages));
  const ranked=await rerankChunks(chunks,terms,hints,run?.semantic);
  const chosen=coverAspects(ranked,terms,limit-local.length).concat(local);
  if(run) run.stats.passages=chosen.length;
  return asContext(bundles,chosen);
}

function asContext(bundles:Bundle[],chosen:Passage[]) {
  const passages = new Map(chosen.map((passage, i) => {
    const copy = { ...passage, id: "p" + (i+1) };
    const parent = sourceOf.get(passage);
    if (parent) sourceOf.set(copy,parent);
    return [copy.id, copy] as const;
  }));
  const links = new Map(bundles.flatMap(bundle => bundle.links.filter(link => /신청|접수|지원|등록|모집|공고|apply|register|submission/i.test(link.label)).slice(0, 20)).map((link, i) => [`l${i + 1}`, { ...link, id: `l${i + 1}` }]));
  const data = { passages: [...passages.values()], links: [...links.values()].map(({ id, label, kind, publisherUrl }) => ({ id, label, kind, publisherUrl })) };
  return { data, passages, links };
}

export function checkRef(ref: EvidenceRef | null | undefined, passages: Map<string, Passage>): Evidence | undefined {
  if (!ref) return undefined;
  const passage = passages.get(ref.passageId);
  if (!passage) return undefined;
  let quote = ref.quote;
  if (!normalized(passage.text).includes(normalized(quote))) {
    const words = quote.normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.join("").length < 6) return undefined;
    const pattern = words.join("[\\s\\p{P}]*");
    const original = new RegExp(pattern, "iu").exec(passage.text)?.[0];
    if (!original) return undefined;
    quote = original;
  }
  // Reject citations cut mid-word, before a negation or before a range qualifier.
  const fragment = normalized(quote);
  const local = normalized(passage.text).indexOf(fragment);
  if (!fragment || local < 0) return undefined;
  // Inspect the text immediately outside the selected slice too. Parent
  // passages are never attached to the serialized model prompt.
  const parent = sourceOf.get(passage);
  const body = normalized(parent?.text ?? passage.text);
  const start = parent ? normalized(parent.text.slice(0,parent.offset)).length : 0;
  const base = body.indexOf(normalized(passage.text),start);
  if (base < 0) return undefined;
  const offset = base + local;
  const before = body.slice(0,offset);
  const after = body.slice(offset + fragment.length);
  if (/(?:불|미|비)$/.test(before) && /^(?:가능|인정|포함|대상|해당|허용)/.test(fragment)) return undefined;
  if (/^(?:무료|유료|필수|의무|면제|자동|가능|대상|인정)$/.test(fragment.split(/\s/).at(-1)!) &&
      /^(?:가|이|는|은)?\s*(?:아님|아니|아닙|제외|불가|하지\s*않)/.test(after)) return undefined;
  if (/^(?:\d)/.test(fragment) && /(?:최소|최대|미만|초과)\s*$/.test(before)) return undefined;
  if (/\d$/.test(fragment) && /^(?:[.,:]\d|만\s*원|천\s*원|억\s*원|%)/.test(after)) return undefined;
  if (/^\d/.test(fragment) && /\d[.,:]$/.test(before)) return undefined;
  if (/^\s*(?:할\s*수\s*없|되지\s*않|인\s*경우에만|에\s*한(?:함|해)|만\s*(?:신청|해당|가능)|[~∼～]\s*(?:20)?\d)/.test(after)) return undefined;
  if (/^\s*(?:하지\s*않|하지\s*못|아님|불가|제외|금지|이상|이하|미만|초과|[~∼～]\s*\d)/.test(after) ||
    (/\d$/.test(fragment) && /^\d/.test(after)) ||
    (/^\d/.test(fragment) && /\d$/.test(body.slice(0,offset))) ||
    (fragment.startsWith("가능") && body[offset-1]==="불")) return undefined;
  const { title, url, page, fileName, locator, publisherUrl, kind, extraction, externalPdf, postedAt, modifiedAt, pdfOcrField } = passage;
  // Helpers can also cite an unsplit parent. Reject cross-row joins and
  // ambiguous repeated quotations instead of assigning the first header.
  let tableRow = passage.tableRow;
  if (passage.tableRows?.length) {
    const at = passage.text.indexOf(quote);
    const matches = passage.tableRows.filter(t => t.grid && t.start < at+quote.length && at < t.start+t.text.length);
    if (matches.length) {
      if (at < 0 || matches.length !== 1 || !matches[0].text.includes(quote) ||
          passage.text.lastIndexOf(quote) !== at) return;
      tableRow = matches[0].grid;
    }
  }
  return { title, url, page, fileName, locator, publisherUrl, kind, extraction, externalPdf, postedAt, modifiedAt,
    ...(tableRow ? {tableRow} : {}),
    pdfOcrField: quote === passage.text ? pdfOcrField : undefined, quote, translation: ref.translation || undefined };
}
