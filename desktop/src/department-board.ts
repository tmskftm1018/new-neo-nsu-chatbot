import { load } from "cheerio";
import { departmentHtmlBoards } from "./department-board-registry.ts";
import { clean, dateFrom, numberFrom, sameOriginLink } from "./html-board-fields.ts";
import type { NsuEntry, NsuExcludedRow, NsuPage } from "./nsu-source.ts";

export type DepartmentBoard = (typeof departmentHtmlBoards)[number];

export function departmentBoardUrl(board: DepartmentBoard, id?: number, page = 1, keyword?: string) {
  const url = new URL(board.path, "https://" + board.host);
  if (board.format === "gnuboard") {
    url.searchParams.set("bo_table", board.table);
    if (id) url.searchParams.set("wr_id", String(id));
    else if (page > 1) url.searchParams.set("page", String(page));
    if (keyword) {
      url.searchParams.set("sfl", "wr_subject");
      url.searchParams.set("stx", keyword);
    }
  } else {
    url.searchParams.set("mode", id ? "view" : "list");
    if (id) url.searchParams.set("articleNo", String(id));
    else {
      url.searchParams.set("article.offset", String((page - 1) * board.pageSize));
      url.searchParams.set("articleLimit", String(board.pageSize));
    }
    if (keyword) {
      url.searchParams.set("srSearchKey", "article_title");
      url.searchParams.set("srSearchVal", keyword);
    }
  }
  return url.href;
}

function articleId(board: DepartmentBoard, url: URL) {
  if (url.pathname !== board.path) return undefined;
  if (board.format === "gnuboard") {
    if (url.searchParams.get("bo_table") !== board.table) return undefined;
    return numberFrom(url.searchParams.get("wr_id") ?? "");
  }
  if (url.searchParams.get("mode") !== "view") return undefined;
  return numberFrom(url.searchParams.get("articleNo") ?? "");
}

export function departmentNoticeLocation(url: URL) {
  const board = departmentHtmlBoards.find(candidate => candidate.host === url.hostname && candidate.path === url.pathname);
  const id = board && articleId(board, url);
  return board && id ? { board, id } : undefined;
}

export function parseDepartmentBoard(board: DepartmentBoard, html: string, page: number): NsuPage {
  const $ = load(html);
  const gnu = board.format === "gnuboard";
  const table = $(gnu ? "#bo_list table" : "table.board-table").first();
  if (!table.length) throw new Error("The department notice list could not be recognized");
  const emptyRow = gnu ? ".empty_table" : ".b-no-post";
  const rows = table.children("tbody").children("tr").filter((_, row) => !$(row).find(emptyRow).length).toArray();
  const readNumber = (row: (typeof rows)[number]) => numberFrom($(row).find(gnu ? "td.td_num2" : ".b-num-box").text());
  const skipped = (page - 1) * board.pageSize;
  const numbers = rows.flatMap(row => readNumber(row) ?? []);
  const total = gnu ? numberFrom($("#bo_list_total > span").text().match(/Total\s+([\d,]+)\s*건/i)?.[1] ?? "")
    : numbers.length ? Math.max(...numbers) + skipped : page === 1 && (table.find(emptyRow).length || rows.length) ? 0 : undefined;
  if (total === undefined) throw new Error("The department notice count could not be determined");
  const lastLink = $(gnu ? ".pg_end[href]" : '.b-paging-wrap a[title="마지막 페이지로 이동하기"][href]').first().attr("href");
  const base = departmentBoardUrl(board);
  const last = sameOriginLink(lastLink ?? "", base);
  const lastPage = last && (gnu ? numberFrom(last.searchParams.get("page") ?? "")
    : ((numberFrom(last.searchParams.get("article.offset") ?? "") ?? 0) / board.pageSize) + 1);
  const expectedLast = Math.max(1, Math.ceil(total / board.pageSize));
  const entries: NsuEntry[] = [];
  const excluded: NsuExcludedRow[] = [];
  let rejected = lastPage !== undefined && lastPage !== expectedLast ? 1 : 0;
  let numberedPins = gnu;
  let numbered = 0;
  for (const [index, element] of rows.entries()) {
    const row = $(element);
    const number = readNumber(element);
    const pinned = gnu ? row.hasClass("bo_notice")
      : row.parent().hasClass("b-top-notice-list") || row.find(".b-num-box [class*='notice']").length > 0 ||
        (!number && clean(row.find(".b-num-box").text()) === "공지");
    const slot = gnu ? total - skipped - index : number;
    if (gnu && (!slot || (pinned ? page !== 1 : number !== slot))) numberedPins = false;
    if (gnu || !pinned) numbered++;
    const anchor = row.find(gnu ? "td.td_subject .bo_tit a[href]" : ".b-title-box a[data-article-no][href]").first();
    const href = sameOriginLink(anchor.attr("href") ?? "", base);
    const id = href && articleId(board, href);
    const restricted = row.find(".fa-lock, .b-secret, [class*='icon-lock'], img[alt='비밀글']").length > 0;
    const title = clean(anchor.clone().find(".sound_only, .hide, i, img").remove().end().text());
    if ((!pinned && !number) || !id || (!gnu && numberFrom(anchor.attr("data-article-no") ?? "") !== id)) { rejected++; continue; }
    const position = pinned ? (gnu ? slot : undefined) : number;
    if (restricted || !title) {
      excluded.push({ id, number: position, pinned, reason: restricted ? "restricted" : "untitled" });
      rejected++;
      continue;
    }
    const dateCells = row.find(gnu ? ".td_datetime" : ".b-date, .b-td-left .b-m-con span, td.td-border").toArray();
    const posted = dateCells.map(cell => dateFrom($(cell).text())).find(Boolean) ?? "";
    const file = row.find(gnu ? ".fa-download" : ".b-file-box, .b-file, .m-file, .file-down-btn, img[alt='첨부파일']").length;
    entries.push({ id, boardId: board.id, title, posted, modified: posted, pinned, number: position, attachments: file ? 1 : 0 });
  }
  if (numbered !== Math.min(board.pageSize, Math.max(0, total - skipped))) rejected++;
  return { entries, total, excluded, rejected, numberedPins: gnu ? numberedPins : undefined };
}

export function departmentDetailFields(board: DepartmentBoard) {
  return board.format === "gnuboard"
    ? { root: "#bo_v", title: "#bo_v_title .bo_v_tit", body: "#bo_v_con", posted: "#bo_v_info .if_date", files: "#bo_v_file a.view_file_download" }
    : { root: ".bn-view-common01", title: ".b-top-box .b-title-box", body: ".b-content-box .fr-view",
      posted: ".b-date-box", files: ".b-file-box a.file-down-btn" };
}
