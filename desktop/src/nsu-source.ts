import { z } from "zod";
import { load } from "cheerio";
import { officialBody, recognizeOfficialImage, shouldReadPoster } from "./documents.ts";
import type { Bundle, ImageReadings, Reader } from "./documents.ts";
import { additionalCmsBoards } from "./nsu-cms-boards.ts";
import { hangulAttachmentResult, isStructuredFile, pdfAttachmentResult } from "./notice-attachment-result.ts";
import type { AttachmentResult } from "./notice-attachment-result.ts";

type BoardLocation = { host: string; menu: number; path?: string };
type Board = BoardLocation & { id: number; name: string; alternate?: BoardLocation };

export const nsuBoards: readonly Board[] = [
  { id: 2, menu: 187, name: "본교 학사", host: "www.nsu.ac.kr" },
  { id: 3, menu: 189, name: "본교 장학", host: "www.nsu.ac.kr" },
  { id: 1, menu: 186, name: "본교 일반", host: "www.nsu.ac.kr" },
  { id: 782, menu: 3080, name: "본교 비교과", host: "www.nsu.ac.kr" },
  { id: 100, menu: 678, name: "컴퓨터소프트웨어학과", host: "cs.nsu.ac.kr" },
  ...additionalCmsBoards,
];
export const pageSize = 100;
const listEndpoint = "/api/user/board/getBoardContentSummaryList";
const detailEndpoint = "/api/board/getBoardContent";
const nonnegative = z.number().int().nonnegative();
const flag = z.union([z.literal(0), z.literal(1)]);
const rowIdentity = z.object({
  id: nonnegative, board_id: nonnegative,
  row_number: nonnegative.optional(), is_always_on_top: flag,
  is_private: flag, is_readable: flag.optional(),
});
const listedSchema = rowIdentity.extend({
  title: z.string().trim().min(1), registered_date: z.string(), last_modified_date: z.string(),
  attachment_count: nonnegative.optional(),
});
const attachmentSchema = z.object({
  original_filename: z.string().min(1).max(240), url: z.string().max(1800),
  size: nonnegative.optional(),
});
const detailSchema = listedSchema.omit({ row_number: true }).extend({
  body: z.string().nullish(), is_available: flag, is_deleted: flag,
  attachment_list: z.array(attachmentSchema).nullish(),
});
const listSchema = z.object({ total_count: nonnegative, list: z.array(z.unknown()) });
const envelopeSchema = z.object({ code: z.literal(10000), body: z.unknown() });

export type NsuEntry = {
  id: number; boardId: number; title: string; posted: string; modified: string;
  pinned: boolean; number?: number; attachments?: number; linkedNotice?: string;
};
export type NsuExcludedRow = Pick<NsuEntry, "id" | "number" | "pinned"> & { reason: "restricted" | "untitled" | "deleted" };
export type NsuPage = {
  entries: NsuEntry[]; total: number; rejected: number; excluded?: NsuExcludedRow[];
  numberedPins?: boolean;
};
export type NsuDocument = {
  bodyOnly?:boolean;
  entry: NsuEntry; bundle: Bundle; bodyRead: boolean; attachments: number; attachmentsRead: number; retryAttachments: boolean; imagesRead: number;
  attachmentResults?: AttachmentResult[];
};

export function nsuSite(address: string) {
  try {
    const host = new URL(address).hostname;
    return host === "nsu.ac.kr" || host.endsWith(".nsu.ac.kr");
  } catch { return false; }
}

export function boardUrl(board: Board, id?: number) {
  const url = new URL(board.path ?? "/", "https://" + board.host);
  url.searchParams.set("m1", id ? "page_board_detail" : "page");
  url.searchParams.set("menu_id", String(board.menu));
  if (id) url.searchParams.set("board_content_id", String(id));
  return url.href;
}

export function noticeLocation(address: string) {
  if (!nsuSite(address)) return undefined;
  const url = new URL(address);
  if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
  const root = url.pathname === "/" || url.pathname === "/common";
  const host = url.hostname === "nsu.ac.kr" && root ? "www.nsu.ac.kr" : url.hostname;
  const menu = Number(url.searchParams.get("menu_id")?.replace(/%$/, ""));
  const matches = (location: BoardLocation) =>
    location.host === host && location.menu === menu && (location.path ? location.path === url.pathname : root);
  const board = nsuBoards.find(row => matches(row) || (row.alternate && matches(row.alternate)));
  const id = Number(url.searchParams.get("board_content_id")?.replace(/%$/, ""));
  return board && Number.isSafeInteger(id) && id > 0 ? { board, id } : undefined;
}

async function json(host: string, endpoint: string, params: URLSearchParams, signal: AbortSignal, maxBytes = 2_500_000) {
  const address = "https://" + host + endpoint;
  const response = await fetch(address, {
    method: "POST", body: params, redirect: "error", credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(maxBytes > 2_500_000 ? 20000 : 8500)]),
    headers: { Accept: "application/json, text/plain, */*", "User-Agent": "ContextLens/0.1 (public notice reader)" },
  });
  if (!response.ok || !response.body || (response.url&&response.url!==address) ||
    Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new Error("NSU did not return a readable response");
  }
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("NSU response too large");
      raw += decoder.decode(value, { stream: true });
    }
    return envelopeSchema.parse(JSON.parse(raw + decoder.decode())).body;
  } finally { await stream.cancel().catch(() => undefined); }
}

const menuPageSchema = z.object({
  id: nonnegative,
  title: z.string().trim().min(1),
  is_available: z.literal(1),
  is_deleted: z.literal(0),
  is_restrictable: z.literal(0),
  last_modified_date: z.string().optional(),
  content: z.object({ type_code: z.literal(5), data: z.object({ html: z.string().min(1) }) }),
});

export function verifiedNsuPublicMenu(body:unknown,id:number) {
  const menu = menuPageSchema.safeParse(body);
  return menu.success && menu.data.id === id ? menu.data : null;
}

export const publicNsuMenuEndpoint="/api/website/getMenu";
export async function readNsuMenu(host: string, id: number, signal: AbortSignal) {
  if (!/^(?:[a-z\d-]+\.)*nsu\.ac\.kr$/i.test(host) || !Number.isSafeInteger(id) || id < 1) return null;
  const body = await json(host, publicNsuMenuEndpoint, new URLSearchParams({ id: String(id) }), signal);
  return verifiedNsuPublicMenu(body,id);
}

function fromRow(row: z.infer<typeof listedSchema>): NsuEntry {
  return {
    id: row.id, boardId: row.board_id, title: row.title, posted: row.registered_date,
    modified: row.last_modified_date, number: row.row_number, pinned: row.is_always_on_top === 1, attachments: row.attachment_count,
  };
}

export function parseNsuList(value: unknown, boards: ReadonlySet<number>): NsuPage {
  const data = listSchema.parse(value);
  const excluded: NsuExcludedRow[] = [];
  const entries = data.list.flatMap(raw => {
    const identity = rowIdentity.safeParse(raw);
    if (!identity.success || !boards.has(identity.data.board_id)) return [];
    const { id, row_number: number, is_always_on_top, is_private, is_readable } = identity.data;
    const pinned = is_always_on_top === 1;
    const title = (raw as { title?: unknown }).title;
    if (is_private === 1 || is_readable === 0) excluded.push({ id, number, pinned, reason: "restricted" });
    else if (title == null || (typeof title === "string" && !title.trim())) excluded.push({ id, number, pinned, reason: "untitled" });
    else {
      const item = listedSchema.safeParse(raw);
      if (item.success) return [fromRow(item.data)];
    }
    return [];
  });
  return { entries, total: data.total_count, rejected: data.list.length - entries.length, excluded };
}

export async function listNsuNotices(boards: readonly Board[], page: number, signal: AbortSignal, keyword?: string): Promise<NsuPage> {
  const params = new URLSearchParams({
    boardIdList: boards.map(board => board.id).join(","), page: String(page), count: String(keyword ? 20 : pageSize),
    isAvailable: "1", isDeleted: "0", isPrivate: "0", includeBody: "0", parentBoardContentId: "-1",
  });
  if (keyword) params.set("searchOptionList", JSON.stringify([{ code: "3", keyword }]));
  return parseNsuList(await json(boards[0].host, listEndpoint, params, signal), new Set(boards.map(board => board.id)));
}

const publicBody = listedSchema.extend({
  body: z.string().nullish(), is_private: z.literal(0), is_readable: z.literal(1),
  is_available: z.literal(1), is_deleted: z.literal(0),
});

export function parsePublicBodies(value: unknown, boardId: number) {
  return listSchema.parse(value).list.flatMap(raw => {
    const row = publicBody.safeParse(raw);
    if (!row.success || row.data.board_id !== boardId) return [];
    return [{ entry: fromRow(row.data), html: row.data.body ?? "" }];
  });
}

export async function listNsuBodies(board: Board, page: number, signal: AbortSignal) {
  const params = new URLSearchParams({
    boardIdList: String(board.id), page: String(page), count: String(pageSize),
    isAvailable: "1", isDeleted: "0", isPrivate: "0", includeBody: "1", parentBoardContentId: "-1",
  });
  return parsePublicBodies(await json(board.host, listEndpoint, params, signal, 12_000_000), board.id);
}

function attachmentUrl(board: Board, path: string, name: string) {
  if (path.split("/").some(part => part === "." || part === "..")) return undefined;
  const normalizedPath = path.replace(/\/{2,}/g, "/");
  if (/^\/_File\/(?:bbs|up_file)\/[\w.-]+(?:\/[\w.-]+)*$/i.test(normalizedPath)) {
    return new URL(normalizedPath, boardUrl(board)).href;
  }
  if (!/^board\/[\w.-]+(?:\/[\w.-]+)*$/i.test(normalizedPath)) return undefined;
  const url = new URL("/api/file/get", boardUrl(board));
  url.searchParams.set("path", path);
  url.searchParams.set("destFilename", name);
  url.searchParams.set("ignoreDestFilename", "0");
  return url.href;
}

export function bodyImageUrls(html: string, page: string) {
  const $ = load(html);
  const results = $("img[src]").toArray().flatMap(element => {
    try {
      const url = new URL($(element).attr("src") ?? "", page);
      return url.origin === new URL(page).origin && url.pathname === "/api/file/get" && /^html_editor\//.test(url.searchParams.get("path") ?? "") ? [url.href] : [];
    } catch { return []; }
  });
  return [...new Set(results)];
}

export async function readNsuNotice(board: Board, id: number, reader: Reader, signal: AbortSignal, expected?: NsuEntry): Promise<NsuDocument> {
  const params = new URLSearchParams({ id: String(id) });
  const detail = detailSchema.parse(await json(board.host, detailEndpoint, params, signal));
  if (detail.id !== id || detail.board_id !== board.id || detail.is_private !== 0 || detail.is_readable === 0 ||
    detail.is_deleted !== 0 || detail.is_available !== 1) {
    throw new Error("NSU notice did not match the public list");
  }
  const entry = fromRow(detail);
  const url = boardUrl(board, id);
  const bundle = officialBody(detail.body ?? "", entry.title, url);
  const bodyRead = bundle.passages.length > 0;
  const attachments = detail.attachment_list ?? [];
  const expectedAttachments = Math.max(detail.attachment_count ?? 0, expected?.attachments ?? 0, attachments.length);
  if(reader.acceptsBody && bodyRead && expectedAttachments>0 && expectedAttachments===attachments.length &&
    attachments.every(f=>!/(?:수정|정정|변경|연장|취소|재공고|필독)/.test(f.original_filename))){
    const preview={...bundle,passages:bundle.passages.map(p=>({...p,postedAt:entry.posted,modifiedAt:entry.modified,board:board.name}))};
    if(await reader.acceptsBody(preview)){
      signal.throwIfAborted();
      return {entry,bundle:preview,bodyOnly:true,bodyRead,attachments:expectedAttachments,attachmentsRead:0,
        retryAttachments:true,imagesRead:0};
    }
  }
  const attachmentResults: AttachmentResult[] = [];
  let attachmentsRead = 0;
  let retryAttachments = false;
  let imagesRead = 0;
  const readings: ImageReadings = new Map();
  let imageAttempts = 0;
  const recognize = async (link: string, name: string) => {
    if (imageAttempts >= 3) return false;
    imageAttempts++;
    try {
      const passages = await recognizeOfficialImage(reader, link, url, entry.title, name, signal, readings);
      if (!passages.length) return false;
      imagesRead++;
      bundle.passages.push(...passages.filter(p => !bundle.passages.some(old => old.extraction === "ocr" && old.text === p.text)));
      return true;
    } catch { signal.throwIfAborted(); return false; }
  };
  // Pipeline one safe document while the current image or attachment is
  // decoded. The shared document queue still caps concurrent workers at two.
  // Consume results in publication order and never prefetch skipped files.
  const pending = new Map<number, Promise<Bundle | null>>();
  function prefetch(index:number) {
    const file=attachments[index];
    if (!file || index>=12 || pending.has(index) || (file.size??0)>8*1024*1024 ||
      (!/\.pdf$/i.test(file.original_filename) && !isStructuredFile(file.original_filename))) return;
    const address=attachmentUrl(board,file.url,file.original_filename);
    if(!address || signal.aborted)return;
    pending.set(index,Promise.resolve().then(()=>reader.read(address,file.original_filename,signal)).catch(()=>null));
  }
  prefetch(0);
  if (shouldReadPoster(bundle)) {
    const images = bodyImageUrls(detail.body ?? "", url);
    for (const [index, image] of images.slice(0, 3).entries()) await recognize(image, "게시글 이미지 " + (index + 1));
    if (imagesRead) bundle.notices.push(entry.title + " · 게시글 이미지를 자동으로 읽었어요.");
    else if (!bodyRead) bundle.notices.push(entry.title + " · 게시글 본문 미확인");
    if (images.length > imagesRead) bundle.notices.push("게시글 이미지 " + (images.length - imagesRead) + "개는 내용을 읽지 못했어요.");
  }
  for (const [index, file] of attachments.entries()) {
    signal.throwIfAborted();
    prefetch(index+1);
    const link = attachmentUrl(board, file.url, file.original_filename);
    const pdf = /\.pdf$/i.test(file.original_filename);
    const structured = isStructuredFile(file.original_filename);
    const image = /\.(?:png|jpe?g|webp)$/i.test(file.original_filename);
    const skipped = !pdf && !image && !structured ? "unsupported"
      : !link ? "invalid-link" : index >= 12 || (file.size ?? 0) > 8 * 1024 * 1024 ? "limit" : undefined;
    if (skipped || !link) {
      attachmentResults.push({ name: file.original_filename, state: skipped ?? "invalid-link" });
      bundle.notices.push(file.original_filename + " · 첨부 본문 미확인");
      continue;
    }
    if (image) {
      const read = imageAttempts < 3 ? await recognize(link, file.original_filename) : undefined;
      attachmentResults.push({ name: file.original_filename, state: read ? "read" : read === undefined ? "limit" : "image-unreadable" });
      if (read) attachmentsRead++;
      else bundle.notices.push(file.original_filename + " · 첨부 이미지 인식 미확인");
      continue;
    }
    const imported=await pending.get(index) ?? null;
    pending.delete(index);
    signal.throwIfAborted();
    const result = structured ? hangulAttachmentResult(file.original_filename, imported) : pdfAttachmentResult(file.original_filename, imported);
    attachmentResults.push(result);
    const passages = imported?.passages.filter(passage => structured ? Boolean(passage.locator) : passage.page !== undefined) ?? [];
    if (structured && imported?.notices.length) bundle.notices.push(...imported.notices);
    if (!passages.length) {
      if (result.state==="fields-deferred") {
        bundle.notices.push(file.original_filename+" · 이미지형 PDF의 날짜와 자격은 관련 질문을 받을 때 분석해요.");
        continue;
      }
      retryAttachments ||= result.state === "unavailable";
      if (!structured || !imported?.notices.length) bundle.notices.push(file.original_filename + (structured ? " · 첨부 문서 본문 미확인" : " · PDF 내용 미확인"));
      continue;
    }
    attachmentsRead++;
    bundle.passages.push(...passages.map(passage => ({
      ...passage, title: entry.title, publisherUrl: url, fileName: file.original_filename, kind: "official" as const,
    })));
  }
  if (expectedAttachments > attachments.length) bundle.notices.push(entry.title + " · 첨부 목록 일부 미확인");
  bundle.passages = bundle.passages.map(passage => ({ ...passage, postedAt: entry.posted, modifiedAt: entry.modified, board: board.name }));
  return { entry, bundle, bodyRead, attachments: expectedAttachments, attachmentsRead, retryAttachments, imagesRead, attachmentResults };
}
