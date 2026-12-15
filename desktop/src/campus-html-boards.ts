import { load } from "cheerio";
import { nativePublicationDay, NativeNoticeReadError } from "./native-notice-proof.ts";
import { departmentHtmlBoards } from "./department-board-registry.ts";
import { officialBody, publicHtml, recognizeOfficialImage, shouldReadPoster } from "./documents.ts";
import type { Reader } from "./documents.ts";
import { noticeLocation, readNsuNotice } from "./nsu-source.ts";
import type { NsuDocument, NsuEntry, NsuExcludedRow, NsuPage } from "./nsu-source.ts";
import { departmentBoardUrl, departmentDetailFields, departmentNoticeLocation, parseDepartmentBoard } from "./department-board.ts";
import { clean, dateFrom, numberFrom, sameOriginLink } from "./html-board-fields.ts";
import { hangulAttachmentResult, isStructuredFile, pdfAttachmentResult } from "./notice-attachment-result.ts";
import type { AttachmentResult } from "./notice-attachment-result.ts";

// Local IDs are distinct from the positive IDs of the university CMS.
export const htmlBoards = [
  { id: -1, name: "입학처 공지", host: "www.namseoul.net", format: "admission", pageSize: 20 },
  { id: -2, name: "도서관 일반공지", host: "nsulib.nsu.ac.kr", format: "library", pageSize: 30, subject: "1", menu: "105070100" },
  { id: -3, name: "도서관 학술공지", host: "nsulib.nsu.ac.kr", format: "library", pageSize: 30, subject: "2", menu: "105070200" },
  ...departmentHtmlBoards,
] as const;

export type HtmlBoard = (typeof htmlBoards)[number];
const admissionMenu = "RnNfVbLHUGrJz9kJgEyRDQ==";

export function htmlBoardUrl(board: HtmlBoard, id?: number, page = 1, keyword?: string) {
  if (board.format === "department" || board.format === "gnuboard") return departmentBoardUrl(board, id, page, keyword);
  const origin = "https://" + board.host;
  if (board.format === "admission") {
    const url = new URL(id ? "/detail.do" : "/submenu.do", origin);
    url.searchParams.set("menuurl", admissionMenu);
    url.searchParams.set("categoryid", "0");
    if (id) url.searchParams.set("board_seq", String(id));
    else url.searchParams.set("boardid", "2");
    url.searchParams.set("pageNo", String(page));
    if (keyword) {
      url.searchParams.set("searchNo", "1");
      url.searchParams.set("searchtext", keyword);
    }
    return url.href;
  }
  const url = new URL(id ? "/bbs/content/1_" + id : "/bbs/list/1", origin);
  url.searchParams.set("subject_code", board.subject);
  url.searchParams.set("mId", board.menu);
  if (!id) {
    url.searchParams.set("countPerPage", String(board.pageSize));
    url.searchParams.set("pn", String(page));
  }
  if (keyword) {
    url.searchParams.set("searchKind", "title");
    url.searchParams.set("searchKey", keyword);
  }
  return url.href;
}

function libraryRowLink(value: string, base: string, board: Extract<HtmlBoard, { format: "library" }>) {
  const url = sameOriginLink(value, base);
  const link = url?.pathname.match(/^\/bbs\/(content|guestContentPassword)\/1_(\d+)$/);
  if (!link || url?.searchParams.get("subject_code") !== board.subject) return undefined;
  return { id: numberFrom(link[2]), restricted: link[1] !== "content" };
}

export function htmlNoticeLocation(address: string) {
  try {
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
    if (["www.namseoul.net", "namseoul.net"].includes(url.hostname) && url.pathname === "/detail.do" &&
      url.searchParams.get("menuurl") === admissionMenu) {
      const id = numberFrom(url.searchParams.get("board_seq") ?? "");
      return id ? { board: htmlBoards[0], id } : undefined;
    }
    for (const board of [htmlBoards[1], htmlBoards[2]]) {
      if (url.hostname !== board.host) continue;
      const link = libraryRowLink(address, htmlBoardUrl(board), board);
      if (link?.id && !link.restricted) return { board, id: link.id };
    }
    return departmentNoticeLocation(url);
  } catch { /* Links outside the boards are handled by the other campus sources. */ }
  return undefined;
}

export function parseHtmlBoardPage(board: HtmlBoard, html: string, page: number): NsuPage {
  if (board.format === "department" || board.format === "gnuboard") return parseDepartmentBoard(board, html, page);
  const $ = load(html);
  const admission = board.format === "admission";
  const list = $(admission ? ".bl_board_body" : "#divContent table.mobileTable > tbody").first();
  const total = numberFrom($(admission ? ".bl_brd_ctrls_total strong" : ".listInfo .totalcount").first().text());
  if (total === undefined || (!list.length && total > 0)) throw new Error("The official notice list could not be recognized");
  const entries: NsuEntry[] = [];
  const excluded: NsuExcludedRow[] = [];
  let rejected = 0;
  let numberedPins = true;
  const rows = list.children(admission ? ".bl_board_unit" : "tr").toArray();
  const base = htmlBoardUrl(board);
  const skip = (page - 1) * board.pageSize;
  for (const [index, element] of rows.entries()) {
    if (total === 0 && rows.length === 1) break;
    const row = $(element);
    const anchor = row.find(admission ? "a.bl_board_subject" : "td.title a").first();
    const href = anchor.attr("href") ?? "";
    const displayed = numberFrom(row.find(admission ? ".bl_board_no" : "td.num").text());
    const pinned = admission ? row.find(".bl_board_no img").length > 0 : row.hasClass("always");
    const slot = admission ? total - skip - index : skip + index + 1;
    // Both sites include pinned rows in the total and hide their number on the first page.
    if (slot < 1 || slot > total || (pinned ? page !== 1 : slot !== displayed)) numberedPins = false;
    const number = pinned ? slot : displayed;
    if (!admission && number && !href && clean(row.find("td.title").text()) === "관리자에 의해 삭제된 게시물입니다.") {
      // There is no public post ID. A local negative key keeps the displayed slot in the audit.
      excluded.push({ id: -number, number, pinned, reason: "deleted" });
      rejected++;
      continue;
    }
    let id: number | undefined;
    let restricted = false;
    let linkedNotice: string | undefined;
    if (board.format === "admission") {
      const item = href.match(/^javascript:pop_pass_open\('\s*(\d+)','([NY])'\);?$/);
      const linked = href.match(/^javascript:openUrl\('([^']+)','1',\s*'(\d+)'\);?$/);
      id = item ? numberFrom(item[1]) : undefined;
      restricted = item?.[2] === "Y";
      if (linked && noticeLocation(linked[1])) {
        id = numberFrom(linked[2]);
        linkedNotice = linked[1];
      }
    } else {
      const item = libraryRowLink(href, base, board);
      id = item?.id;
      restricted = item?.restricted ?? false;
    }
    const title = clean(anchor.find(".hp_ellipsis").first().text() || anchor.text());
    if (!id || !number) { rejected++; continue; }
    if (restricted || !title) {
      excluded.push({ id, number, pinned, reason: restricted ? "restricted" : "untitled" });
      rejected++;
      continue;
    }
    const posted = dateFrom(row.find(admission ? ".bl_board_date" : "td.reportDate").text());
    const fileMarker = row.find(admission ? ".bl_board_file img" : "td:last-child img[src*='file'], td:last-child a[href]").length;
    entries.push({ id, boardId: board.id, title, posted, modified: posted, pinned, number,
      attachments: linkedNotice ? undefined : fileMarker ? 1 : 0, linkedNotice });
  }
  if (rows.length !== Math.min(board.pageSize, Math.max(0, total - skip)) && total > 0) numberedPins = false;
  return { entries, excluded, total, rejected, numberedPins };
}

export async function listHtmlNotices(board: HtmlBoard, page: number, signal: AbortSignal, keyword?: string, getHtml = publicHtml) {
  const requested = htmlBoardUrl(board, undefined, page, keyword);
  const result = await getHtml(requested, signal);
  const actual = result && sameOriginLink(result.url, requested);
  const expected = new URL(requested);
  if (!result || !actual || actual.pathname !== expected.pathname ||
    [...expected.searchParams].some(([key, value]) => actual.searchParams.get(key) !== value)) {
    throw new Error("The official notice list could not be loaded");
  }
  const parsed = parseHtmlBoardPage(board, result.html, page);
  if (keyword && (board.format === "department" || board.format === "gnuboard")) {
    const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
    const term = normalize(keyword);
    parsed.entries = parsed.entries.filter(entry => normalize(entry.title).includes(term));
  }
  return parsed;
}

export async function readHtmlNotice(board: HtmlBoard, id: number, reader: Reader, signal: AbortSignal, expected?: NsuEntry,
  getHtml = publicHtml, hintsOnly=false): Promise<NsuDocument> {
  // Manual bounded indexing: the current validated public list must prove
  // identity. Never cross to a linked CMS route or read files/OCR for a hint.
  if(hintsOnly&&(!expected||expected.boardId!==board.id||expected.id!==id||expected.linkedNotice))
    throw new NativeNoticeReadError("unregistered","The notice was not registered as a public HTML post");
  const linked = expected?.linkedNotice && noticeLocation(expected.linkedNotice);
  if (linked && expected) {
    const result = await readNsuNotice(linked.board, linked.id, reader, signal);
    return { ...result, entry: expected };
  }
  const url = htmlBoardUrl(board, id);
  const page = await getHtml(url, signal,hintsOnly?(candidate=>candidate===url):undefined);
  if(!page)throw new NativeNoticeReadError("unreachable","The official notice could not be loaded");
  const actual=htmlNoticeLocation(page.url);
  if(actual?.id!==id||actual.board.id!==board.id||hintsOnly&&page.url!==url)
    throw new NativeNoticeReadError("identity","The official notice could not be loaded");
  const $ = load(page.html);
  const fields = board.format === "admission" ? {
    root: ".bl_boardView", body: ".board-view__cont", title: ".bl_boardView_subject", posted: ".bl_boardView_infos dl", files: ".bl_boardView_infos a[href]",
  } : board.format === "library" ? {
    root: ".boardDetailW .boardDetail", body: ".boardContent", title: ".boardInfoTitle", posted: ".writeInfo", files: ".additionalItems a[href]",
  } : departmentDetailFields(board);
  const root = $(fields.root).first();
  const body = root.find(fields.body).first();
  const title = clean(root.find(fields.title).first().text());
  if (!title || !body.length) throw new NativeNoticeReadError("shape","The official notice body could not be recognized");
  const field=root.find(fields.posted).first();
  let pageDate=dateFrom(field.text());
  if(hintsOnly){
    const readFailure="The public HTML notice changed or could not be identified";
    if(root.find("input[type=password], .b-secret, .fa-lock, [class*='icon-lock']").length)
      throw new NativeNoticeReadError("restricted",readFailure);
    if(!expected||title!==expected.title)throw new NativeNoticeReadError("listing-change",readFailure);
    // A semantic datetime is accepted only on <time> inside the exact
    // existing publication-date field. Never consult global head or prose.
    if(field.is("[hidden], [aria-hidden=true], template"))throw new NativeNoticeReadError("date-unavailable",readFailure);
    const scope=field.clone();
    scope.find("script,style,template,noscript,[hidden],[aria-hidden=true]").remove();
    const stamps=scope.is("time[datetime]")?[scope.attr("datetime")]:
      scope.find("time[datetime]").toArray().map(node=>$(node).attr("datetime"));
    const proof=nativePublicationDay(scope.text(),stamps);
    if(proof.reason)throw new NativeNoticeReadError(proof.reason,readFailure);
    if(proof.date!==expected.posted)throw new NativeNoticeReadError("listing-change",readFailure);
    pageDate=proof.date;
  }
  const posted = pageDate || expected?.posted || "";
  const entry: NsuEntry = {
    ...expected, id, boardId: board.id, title, posted, modified: expected?.modified ?? posted, pinned: expected?.pinned ?? false,
  };
  const bundle = officialBody(body.html() ?? "", title, url);
  const bodyRead = bundle.passages.length > 0;
  if(hintsOnly)return {entry,bundle,bodyOnly:true,bodyRead,attachments:expected?.attachments??0,attachmentsRead:0,
    retryAttachments:true,imagesRead:0};
  let imagesRead = 0;
  if (shouldReadPoster(bundle)) {
    const images = [...new Set(body.find("img[src]").toArray().flatMap(img => {
      const src = sameOriginLink($(img).attr("src") ?? "", url);
      return src && src.href !== url ? [src.href] : [];
    }))];
    for (const [index, image] of images.slice(0, 3).entries()) {
      try {
        const passages = await recognizeOfficialImage(reader, image, url, title, "게시글 이미지 " + (index + 1), signal);
        if (passages.length) imagesRead++;
        bundle.passages.push(...passages);
      } catch { signal.throwIfAborted(); }
    }
    if (imagesRead) bundle.notices.push("게시글 이미지를 자동으로 읽었어요.");
    else if (!bodyRead) bundle.notices.push("게시글 본문 미확인");
    else if (images.length) bundle.notices.push("게시글에 포함된 이미지를 읽지 못했어요.");
  }
  const fileLinks = new Map(root.find(fields.files).toArray().flatMap(item => {
    const file = sameOriginLink($(item).attr("href") ?? "", url);
    const label = board.format === "gnuboard" ? $(item).find("strong").first().text()
      : board.format === "department" ? $(item).children("span").last().text() || $(item).text() : $(item).text();
    const name = clean(file?.searchParams.get("ofn") ?? label).replace(/\s+\([\d,]+\s*Bytes\)$/i, "");
    return file && file.href !== url && name ? [[file.href, name] as const] : [];
  }));
  let attachmentsRead = 0;
  let retryAttachments = false;
  const attachmentResults: AttachmentResult[] = [];
  if(reader.acceptsBody && bodyRead && fileLinks.size>0 && (expected?.attachments??0)<=fileLinks.size &&
     [...fileLinks.values()].every(name=>!/(?:수정|정정|변경|연장|취소|재공고|필독)/.test(name))){
    const preview={...bundle,passages:bundle.passages.map(p=>({...p,postedAt:posted,modifiedAt:posted,board:board.name}))};
    if(await reader.acceptsBody(preview)){
      signal.throwIfAborted();
      return {entry,bundle:preview,bodyOnly:true,bodyRead,attachments:fileLinks.size,attachmentsRead:0,
        retryAttachments:true,imagesRead};
    }
  }
  for (const [index, [link, fileName]] of [...fileLinks].entries()) {
    const pdf = /\.pdf$/i.test(fileName);
    const structured = isStructuredFile(fileName);
    if (index < 8 && (pdf || structured)) {
      let imported = null;
      try { imported = await reader.read(link, fileName, signal); }
      catch { signal.throwIfAborted(); }
      const result = structured ? hangulAttachmentResult(fileName, imported) : pdfAttachmentResult(fileName, imported);
      attachmentResults.push(result);
      const passages = imported?.passages.filter(passage => structured ? Boolean(passage.locator) : passage.page !== undefined) ?? [];
      if (structured && imported?.notices.length) bundle.notices.push(...imported.notices);
      if (passages.length) {
        attachmentsRead++;
        bundle.passages.push(...passages.map(passage => ({
          ...passage, title, url: link, publisherUrl: url, fileName, kind: "official" as const,
        })));
        continue;
      }
      retryAttachments ||= result.state === "unavailable";
      if (structured && imported?.notices.length) continue;
    } else {
      attachmentResults.push({ name: fileName, state: pdf || structured ? "limit" : "unsupported" });
    }
    bundle.notices.push(fileName + " · 첨부 본문 미확인");
  }
  const attachments = Math.max(fileLinks.size, expected?.attachments ?? 0);
  if (fileLinks.size < attachments) bundle.notices.push("첨부 목록 일부 미확인");
  bundle.passages = bundle.passages.map(passage => ({ ...passage, postedAt: posted, modifiedAt: posted, board: board.name }));
  return { entry, bundle, bodyRead, attachments, attachmentsRead, retryAttachments, imagesRead, attachmentResults };
}
