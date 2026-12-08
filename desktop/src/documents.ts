import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { Worker } from "node:worker_threads";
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
import type { Evidence, EvidenceRef } from "./contracts.ts";
import type { AdmissionOnlineDates, AdmissionOnlineRow } from "./admission-schedule.ts";

const MB = 1024 * 1024;
const MAX_PDF = 8 * MB;
const publicPolicy = { maxBytes: MAX_PDF, mime: "text/html,application/pdf,text/plain,*/*" };
const brief = (text: string) => text.replace(/\s+/g, " ").trim();
const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString() === "%PDF-";
const attachmentFile = /\.(?:pdf|hwp[x]?|docx|pptx)(?:[?#\s)]|$)/i;
const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(pngHeader)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return undefined;
}

export type Passage = { id: string; title: string; text: string; url?: string; publisherUrl?: string; fileName?: string; page?: number; externalPdf?: boolean; kind: Evidence["kind"]; extraction?: Evidence["extraction"]; ocrDeadlineLines?: string[]; postedAt?: string; modifiedAt?: string; board?: string; admissionOnlineDates?: AdmissionOnlineDates };
export type DocLink = { id: string; kind: "page"; url: string; label: string; publisherUrl: string };
export type Bundle = {
  url: string; title: string; passages: Passage[]; links: DocLink[]; notices: string[];
  admissionPdfUrl?: string; pdfPageCount?: number; pdfReadIssue?: "limit" | "decode-failed";
};
export type Reader = {
  read(url: string, title: string, signal: AbortSignal): Promise<Bundle | null>;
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

async function readPublic(address: string, signal: AbortSignal, policy = publicPolicy) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  let url = publicUrl(address);
  for (let count = 0; url && count < 4; count++) {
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

export async function publicHtml(address: string, signal: AbortSignal) {
  const page = await readPublic(address, signal, { maxBytes: 2 * MB, mime: "text/html,application/xhtml+xml" });
  if (!page || !/html/i.test(page.type)) return null;
  const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(page.type)?.[1];
  return { url: page.url, html: loadBuffer(page.bytes, { encoding: { transportLayerEncodingLabel: charset } }).html() };
}

function fileName(url: string, label: string, disposition: string) {
  const encoded = /(filename\*=UTF-8''([^;]+)|filename="([^"\r\n]+)"|filename=([^;\r\n]+))/i.exec(disposition);
  const path = new URL(url).pathname.split("/").at(-1) ?? "";
  const name = encoded?.[2] || encoded?.[3] || encoded?.[4] || (/\.pdf$/i.test(path) ? path : label || "첨부 문서.pdf");
  try { return decodeURIComponent(name).replace(/[\/\\]/g, "_").slice(0, 180); }
  catch { return name.slice(0, 180); }
}

type PdfText = { pages: string[]; pageCount?: number; limited?: boolean };

async function pdfPages(bytes: Uint8Array, signal: AbortSignal): Promise<PdfText> {
  const input = Uint8Array.from(bytes).buffer;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  deadline.throwIfAborted();
  const worker = new Worker(new URL("./pdf-worker.mjs", import.meta.url), { workerData: input, transferList: [input], resourceLimits: { maxOldGenerationSizeMb: 128 } });
  try {
    return await new Promise((resolve, reject) => {
      const aborted = () => reject(deadline.reason);
      deadline.addEventListener("abort", aborted, { once: true });
      worker.once("message", (message: PdfText) => { deadline.removeEventListener("abort", aborted); resolve(message); });
      worker.once("error", reject);
      worker.once("exit", (code) => { if (code !== 0) reject(new Error("PDF worker stopped")); });
    });
  } finally {
    await worker.terminate();
  }
}

export async function readAdmissionsPdf(address: string, title: string, publisherUrl: string, pages: number[], signal: AbortSignal, schedulePage?: number) {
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
    const worker = new Worker(new URL("./pdf-worker.mjs", import.meta.url), {
      workerData: { file, length, pages: selected, schedulePage }, resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    try {
      const result = await new Promise<{ page: number; text: string; ocr?: boolean; admissionOnlineRow?: AdmissionOnlineRow }[]>((resolve, reject) => {
        const cancel = () => reject(deadline.reason);
        deadline.addEventListener("abort", cancel, { once: true });
        worker.once("message", ({ pages }) => { deadline.removeEventListener("abort", cancel); resolve(pages); });
        worker.once("error", reject);
        worker.once("exit", code => { if (code) reject(new Error("PDF worker stopped")); });
      });
      return result.flatMap(({ page, text, ocr, admissionOnlineRow }) => splitPassages(text, {
        title, url: url.href, publisherUrl, fileName: title + ".pdf", page, kind: "official", externalPdf: true,
        extraction: ocr ? "ocr" : undefined, admissionOnlineDates: admissionOnlineRow?.dates,
      }));
    } finally { await worker.terminate(); }
  } catch { signal.throwIfAborted(); return []; }
  finally {
    await unlink(file).catch(() => undefined);
    await rmdir(temporary).catch(() => undefined);
  }
}

function splitPassages(value: string, data: Omit<Passage, "id" | "text">) {
  const text = brief(value);
  if (!text) return [];
  const passages: Passage[] = [];
  for (let offset = 0; offset < Math.min(text.length, 30_000); offset += 1040) {
    passages.push({ ...data, id: "", text: text.slice(offset, offset + 1250) });
    if (offset + 1250 >= text.length) break;
  }
  return passages;
}

export function userPassages(text: string, title: string) { return splitPassages(text, { title, kind: "user" }); }

export async function recognizeOfficialImage(reader: Reader, imageUrl: string, publisherUrl: string, title: string, fileName: string, signal: AbortSignal) {
  const checkDeadlines = /연장/.test(title);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(checkDeadlines ? 22_000 : 13_000)]);
  const image = await reader.image(imageUrl, deadline, 3 * MB);
  const encoded = image?.match(/^data:image\/(?:jpeg|png|webp);base64,([a-z\d+/=]+)$/i)?.[1];
  if (!encoded) return [];
  deadline.throwIfAborted();
  const worker = new Worker(new URL("./campus-ocr-worker.mjs", import.meta.url), {
    workerData: { bytes: Buffer.from(encoded, "base64"), checkDeadlines }, resourceLimits: { maxOldGenerationSizeMb: 192 },
  });
  try {
    const { text, confirmed } = await new Promise<{ text: string; confirmed: string[] }>((resolve, reject) => {
      const cancel = () => reject(deadline.reason);
      deadline.addEventListener("abort", cancel, { once: true });
      worker.once("message", message => { deadline.removeEventListener("abort", cancel); resolve(message); });
      worker.once("error", reject);
      worker.once("exit", () => reject(new Error("OCR worker stopped")));
    });
    return splitPassages(text, { title, fileName, url: imageUrl, publisherUrl, kind: "official", extraction: "ocr" })
      .map(passage => ({ ...passage, ocrDeadlineLines: confirmed.filter(line => passage.text.includes(line)) }));
  } finally { await worker.terminate(); }
}

export function officialBody(html: string, title: string, url: string): Bundle {
  const $ = load(html);
  $("script, style, noscript, template, svg, iframe, [hidden]").remove();
  const links: DocLink[] = $("a[href]").toArray().flatMap(element => {
    try {
      const label = brief($(element).text());
      const target = publicUrl(new URL($(element).attr("href") ?? "", url).href);
      return label && target && target.href !== url ? [{ id: "", kind: "page", url: target.href, label, publisherUrl: url }] : [];
    } catch { return []; }
  });
  $("p, li, td, th, div, br, h1, h2, h3, h4, dt, dd").prepend(" ");
  const body = brief($("body").text());
  const passages = body ? splitPassages(body, { title, url, kind: "official" }) : [];
  return { title, url, passages, links, notices: [] };
}

export const reader: Reader = {
  async read(address, label, signal) {
    try {
      const main = await readPublic(address, signal);
      if (!main) return null;
      const kind = sourceTier(main.url) === "institutional" ? "official" : "source";
      const bundle: Bundle = { title: label || new URL(main.url).hostname, url: main.url, links: [], passages: [], notices: [] };
      if (isPdf(main.bytes)) {
        const name = fileName(main.url, label, main.disposition);
        const { pages, pageCount, limited } = await pdfPages(main.bytes, signal);
        bundle.pdfPageCount = pageCount;
        bundle.pdfReadIssue = limited ? "limit" : pageCount === undefined ? "decode-failed" : undefined;
        bundle.passages = pages.flatMap((text, i) => splitPassages(text, { title: bundle.title, url: main.url, kind, fileName: name, page: i + 1 }));
        if (!bundle.passages.length) bundle.notices.push(`${name} · 본문 미확인`);
        return bundle;
      }
      if (!/html|text|xhtml/i.test(main.type)) return null;
      const $ = loadBuffer(main.bytes, { encoding: { transportLayerEncodingLabel: /charset\s*=\s*["']?([^;"'\s]+)/i.exec(main.type)?.[1] } });
      $("script, style, noscript, template, svg, iframe, nav, [role=navigation], [hidden]").remove();
      const documentTitle = [$("meta[property='og:title']").attr("content"), $("title").first().text(), $("h1").first().text()]
        .map(value => brief(value ?? "")).find(Boolean)?.slice(0, 200);
      bundle.title = documentTitle ?? bundle.title;
      const root = $("main, article, [role=main], #contents, #content, .board-view, .board_view").filter((_, element) => $(element).text().trim().length > 160).first();
      const body = root.length ? root : $("body");
      body.find("p,li,td,th,div,section,h1,h2,h3,dt,dd,br").prepend(" ");
      const content = { title: bundle.title, url: main.url, kind } as const;
      bundle.passages = splitPassages(`${documentTitle ?? ""} ${body.text()}`, content);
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
        const score = (labelIsPdf || pathIsPdf ? 8 : 0) + (downloadTarget || $(anchor).attr("download") !== undefined ? 4 : 0) + (attachmentFile.test(caption) ? 1 : 0);
        if (score >= 4) attachments.push({ url: link.href, label: caption, score });
        if (caption) bundle.links.push({ id: "", kind: "page", url: link.href, label: caption.slice(0, 170), publisherUrl: main.url });
      }
      for (const attachment of attachments.sort((a, b) => b.score - a.score).slice(0, 3)) {
        try {
          const file = await readPublic(attachment.url, signal);
          if (!file || !isPdf(file.bytes)) {
            if (/첨부|붙임|요강|attachment|\.hwp[x]?(?:\s|$)|\.pdf(?:\s|$)/i.test(`${attachment.label} ${attachment.url}`)) bundle.notices.push(`${attachment.label || "첨부 자료"} · 본문 미확인`);
            continue;
          }
          const name = fileName(file.url, attachment.label, file.disposition);
          const { pages } = await pdfPages(file.bytes, signal);
          const passages = pages.flatMap((text, i) => splitPassages(text, { title: bundle.title, url: file.url, publisherUrl: main.url, kind, fileName: name, page: i + 1 }));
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
    return pages.flatMap((text, i) => splitPassages(text, { title: name, fileName: name, page: i + 1, kind: "user" }));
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
  const keywords = [...new Set(normalized(terms + " " + additionalTerms).match(/[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 55);
  const ranked = (passages: Passage[]) => passages.map(passage => {
    const text = normalized(passage.text);
    const score = keywords.reduce((sum, keyword) => sum + Number(text.includes(keyword)), 0);
    return { passage, score };
  }).sort((a, b) => b.score - a.score).map(row => row.passage);
  const perBundle = Math.max(2, Math.floor((limit - Math.min(4, extra.length)) / Math.max(1, bundles.length)));
  const chosen = bundles.flatMap(bundle => {
    const pages = ranked(bundle.passages);
    const anchor = bundle.passages.find(passage => !passage.fileName);
    return [...new Set([...(anchor ? [anchor] : []), ...pages])].slice(0, perBundle);
  }).slice(0, limit - Math.min(4, extra.length)).concat(ranked(extra).slice(0, 4));
  const passages = new Map(chosen.map((passage, i) => [`p${i + 1}`, { ...passage, id: `p${i + 1}` }]));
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
  const { title, url, page, fileName, publisherUrl, kind, extraction, externalPdf, postedAt, modifiedAt } = passage;
  return { title, url, page, fileName, publisherUrl, kind, extraction, externalPdf, postedAt, modifiedAt, quote, translation: ref.translation || undefined };
}
