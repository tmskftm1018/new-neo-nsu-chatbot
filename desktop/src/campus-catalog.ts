import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { normalized } from "../../lib/verification.ts";
import type { CampusBoardStatus } from "./contracts.ts";
import type { Bundle, Reader } from "./documents.ts";
import { boardUrl, listNsuNotices, noticeLocation, nsuBoards, pageSize, readNsuNotice } from "./nsu-source.ts";
import type { NsuDocument, NsuEntry, NsuExcludedRow } from "./nsu-source.ts";
import { academicTerm } from "./academic-notices.ts";
import { relatedDepartments } from "./nsu-departments.ts";
import { htmlBoards, htmlBoardUrl, htmlNoticeLocation, listHtmlNotices, readHtmlNotice } from "./campus-html-boards.ts";
import type { HtmlBoard } from "./campus-html-boards.ts";

type Board = (typeof nsuBoards)[number] | HtmlBoard;
type Listing = {
  boardId: number; checkedAt: string; total: number | null; entries: NsuEntry[];
  missing: number | null; incomplete: boolean; pages: number;
  restricted?: number; untitled?: number; deleted?: number;
};
type Detail = { fetchedAt: string; modified: string; document?: NsuDocument };
type Catalog = { listings: Listing[]; details: Record<string, Detail> };
type RecentPost = { title: string; url: string; posted: string; bodyRead: boolean; bundle?: Bundle };
type CampusAnswer = { bundles: Bundle[]; note?: string; recentPosts?: RecentPost[] };
type Source = {
  list: (boards: readonly Board[], page: number, signal: AbortSignal, keyword?: string) => ReturnType<typeof listNsuNotices>;
  read: (board: Board, id: number, reader: Reader, signal: AbortSignal, entry?: NsuEntry) => Promise<NsuDocument>;
};
const isHtmlBoard = (board: Board): board is HtmlBoard => "format" in board;
const source: Source = {
  list(boards, page, signal, keyword) {
    const [board] = boards;
    return isHtmlBoard(board)
      ? listHtmlNotices(board, page, signal, keyword)
      : listNsuNotices(boards.filter((candidate): candidate is (typeof nsuBoards)[number] => !isHtmlBoard(candidate)), page, signal, keyword);
  },
  read(board, id, reader, signal, entry) {
    return isHtmlBoard(board) ? readHtmlNotice(board, id, reader, signal, entry) : readNsuNotice(board, id, reader, signal, entry);
  },
};
const campusBoards: readonly Board[] = [...htmlBoards, ...nsuBoards];
const freshFor = 10 * 60_000;
const keyOf = (row: { boardId: number; id: number }) => row.boardId + ":" + row.id;
const boardById = new Map(campusBoards.map(board => [board.id, board]));
const empty = (): Catalog => ({ listings: [], details: {} });
const ignored = new Set(["남서울대학교", "남서울대", "공지", "공지사항", "공고", "최근", "최신", "교내", "일반공지", "학술공지",
  "게시판", "일반게시판", "학과소식", "학사공지",
  "찾아줘", "알려줘", "보여줘", "에요", "인가요", "어떻게", "언제", "학년도", "학기", "일정", "기간", "이번", "목록"]);
const compact = (text: string) => normalized(text).replace(/[^\p{L}\p{N}]/gu, "");
const hasBodyOcr = (document?: NsuDocument) => document?.bundle.passages.some(
  passage => passage.extraction === "ocr" && /^게시글 이미지 \d+$/.test(passage.fileName ?? ""),
) ?? false;

export async function parallel<T, R>(rows: readonly T[], limit: number, run: (row: T) => Promise<R>) {
  const result: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(rows.length, limit) }, async () => {
    while (next < rows.length) {
      const index = next++;
      result[index] = await run(rows[index]);
    }
  }));
  return result;
}

export async function scanBoard(board: Board, signal: AbortSignal, list = source.list): Promise<Listing> {
  const entries = new Map<number, NsuEntry>();
  const excluded = new Map<number, NsuExcludedRow["reason"]>();
  const numbers = new Set<number>();
  const normalIds = new Set<number>();
  let total: number | null = null;
  let incomplete = false;
  let pages = 0;
  const perPage = isHtmlBoard(board) ? board.pageSize : pageSize;
  const maxPages = isHtmlBoard(board) ? 100 : 40;
  for (let page = 1; page <= maxPages; page++) {
    let result;
    try {
      result = await list([board], page, signal).catch(async () => {
        await wait(250, undefined, { signal });
        return list([board], page, signal);
      });
    }
    catch { signal.throwIfAborted(); incomplete = true; break; }
    pages++;
    if (total === null) total = result.total;
    const exclusions = result.excluded ?? [];
    if (result.total !== total || result.rejected > exclusions.length || result.numberedPins === false) incomplete = true;
    for (const entry of [...result.entries, ...exclusions]) {
      if (entry.pinned && !result.numberedPins) continue;
      if (!entry.number || entry.number > total || numbers.has(entry.number) || normalIds.has(entry.id)) incomplete = true;
      else numbers.add(entry.number);
      normalIds.add(entry.id);
    }
    for (const entry of result.entries) entries.set(entry.id, entry);
    for (const row of exclusions) excluded.set(row.id, row.reason);
    if (page >= Math.ceil(total / perPage)) break;
  }
  const missing = total === null ? null : Math.max(0, total - numbers.size);
  const counts = { restricted: 0, untitled: 0, deleted: 0 };
  for (const reason of excluded.values()) counts[reason]++;
  return {
    boardId: board.id, checkedAt: new Date().toISOString(), total, entries: [...entries.values()].filter(entry => !excluded.has(entry.id)),
    pages, missing, incomplete: incomplete || missing !== 0, ...counts,
  };
}

function recentEnough(detail: Detail | undefined, entry: NsuEntry, period: number) {
  return detail?.modified === entry.modified && Date.now() - Date.parse(detail.fetchedAt) < period;
}

function extractTerms(query: string) {
  return [...new Set(normalized(query).match(/[\p{L}][\p{L}\p{N}]{1,}/gu) ?? [])]
    .map(word => word.replace(/(?:까지|에서|만|이랑|인가요|인가|은|는|이|가|을|를|의|에)$/, ""))
    .filter(word => word.length >= 2 && !ignored.has(word)).slice(0, 10);
}

function rank(entry: NsuEntry, terms: string[], years: string[], semester: string | undefined, remote: boolean) {
  const title = compact(entry.title);
  const term = academicTerm(entry.title, true);
  const titleYears: string[] = entry.title.match(/20\d{2}/g) ?? [];
  if (years.length && titleYears.length && !years.some(year => titleYears.includes(year))) return -1;
  const titleSemesters = term ? [term.semester] : [...entry.title.matchAll(/([12])\s*학기/g)].map(match => match[1]);
  if (semester && titleSemesters.length && !titleSemesters.includes(semester)) return -1;
  const match = terms.reduce((score, term) => score + (title.includes(compact(term)) ? Math.min(10, term.length * 2) : 0), 0);
  if (!match && !remote) return -1;
  const exactScope = semester && term?.semester === semester && years.includes(term.year);
  return match + Number(remote) + (years.some(year => title.includes(year)) ? 5 : 0) +
    (exactScope && match ? 10 : 0) + (/정정|연장|변경|수정/.test(entry.title) ? 1 : 0);
}

function noticeScope(query: string, scopeQuestion = query) {
  const departments = relatedDepartments(scopeQuestion);
  const locations = departments.map(([address]) => new URL(address));
  const asksDormitory = /기숙사|생활관|엘림/.test(scopeQuestion);
  const asksAdmissionBoard = /입학처|입학안내/.test(scopeQuestion);
  const asksLibraryBoard = /도서관|성암기념중앙도서관/.test(scopeQuestion);
  const libraryCategory = /학술\s*공지/.test(scopeQuestion) ? "2" : /일반\s*공지/.test(scopeQuestion) ? "1" : undefined;
  const departmentCategory = /학과\s*소식/.test(scopeQuestion) ? "news" : /학사\s*공지/.test(scopeQuestion) ? "academic" : undefined;
  if (asksDormitory) locations.push(new URL("https://elimdorm.nsu.ac.kr/"));
  const scopeTerms = departments.flatMap(([, ...names]) => names.flatMap(name => {
    const key = compact(name);
    return [key, key.replace(/학과$|학부$/, ""), ...name.split(/\s+/).map(compact)];
  }));
  if (departments.some(([url]) => new URL(url).hostname === "cs.nsu.ac.kr")) scopeTerms.push("컴소과", "컴소학과");
  if (asksDormitory) scopeTerms.push("기숙사", "생활관", "엘림", "엘림생활관");
  if (asksAdmissionBoard) scopeTerms.push("입학처", "입학안내");
  if (asksLibraryBoard) scopeTerms.push("도서관", "중앙도서관", "성암기념중앙도서관");
  if (libraryCategory) scopeTerms.push(libraryCategory === "1" ? "일반" : "학술");
  if (departmentCategory) scopeTerms.push(...(departmentCategory === "news" ? ["학과", "소식"] : ["학사"]));
  if (/일반\s*게시판/.test(scopeQuestion)) scopeTerms.push("일반");
  const terms = extractTerms(query).filter(term => !scopeTerms.includes(compact(term)));
  const recent = (locations.length > 0 || asksAdmissionBoard || asksLibraryBoard) && !terms.length && /공지|공고|게시판|소식|최신|최근/.test(query);
  const namedCmsBoards = nsuBoards.filter(board => locations.some(location =>
    (board.host === location.hostname && (board.path ?? "/") === location.pathname) ||
    board.alternate?.host === location.hostname,
  ) || (asksDormitory && !departments.length && !recent && board.host === "www.nsu.ac.kr"));
  const namedHtmlBoards = htmlBoards.filter(board => {
    if (board.format === "admission") return asksAdmissionBoard;
    if (board.format === "library") return asksLibraryBoard && (!libraryCategory || libraryCategory === board.subject);
    return locations.some(location => location.hostname === board.host) &&
      (departmentCategory ? board.category === departmentCategory : board.category !== "news");
  });
  const boards = locations.length || namedHtmlBoards.length ? [...namedCmsBoards, ...namedHtmlBoards]
    : nsuBoards.filter(board => board.host === "www.nsu.ac.kr" || board.host === "cs.nsu.ac.kr");
  return { boards, terms, recent };
}

export function createCampusCatalog(directory: string, reader: Reader, api: Source = source) {
  const path = join(directory, "nsu-notices.json");

  async function load(): Promise<Catalog> {
    try {
      const saved: Catalog = JSON.parse(await readFile(path, "utf8"));
      if (Array.isArray(saved.listings) && saved.details && typeof saved.details === "object") return saved;
    } catch { /* A missing or unreadable index can be rebuilt from the public board. */ }
    return empty();
  }

  async function save(catalog: Catalog) {
    await mkdir(directory, { recursive: true });
    const details = Object.entries(catalog.details).sort((a, b) => b[1].fetchedAt.localeCompare(a[1].fetchedAt)).slice(0, 250);
    await writeFile(path + ".tmp", JSON.stringify({ listings: catalog.listings, details: Object.fromEntries(details) }), { mode: 0o600 });
    await rename(path + ".tmp", path);
  }

  async function readOne(catalog: Catalog, board: Board, id: number, signal: AbortSignal, entry?: NsuEntry) {
    const key = keyOf({ boardId: board.id, id });
    const prior = catalog.details[key];
    if (entry && prior?.document && recentEnough(prior, entry, freshFor)) return prior.document;
    const fetchedAt = new Date().toISOString();
    try {
      const document = await api.read(board, id, reader, signal, entry);
      catalog.details[key] = { fetchedAt, modified: document.entry.modified, document };
      return document;
    } catch {
      signal.throwIfAborted();
      catalog.details[key] = { fetchedAt, modified: entry?.modified ?? "" };
      return undefined;
    }
  }

  function summary(catalog: Catalog): CampusBoardStatus[] {
    return catalog.listings.flatMap(listing => {
      const board = boardById.get(listing.boardId);
      if (!board) return [];
      const details = listing.entries.map(entry => ({ entry, detail: catalog.details[keyOf(entry)] }))
        .map(({ entry, detail }) => detail && detail.modified === entry.modified ? { entry, detail } : { entry, detail: undefined });
      const attempted = details.filter(({ detail }) => detail);
      const bodyRead = attempted.filter(({ detail }) => detail?.document?.bodyRead).length;
      const bodyOcrRead = attempted.filter(({ detail }) => !detail?.document?.bodyRead && hasBodyOcr(detail?.document)).length;
      const attachmentCount = ({ entry, detail }: (typeof details)[number]) => Math.max(entry.attachments ?? 0, detail?.document?.attachments ?? 0);
      return [{
        name: board.name, url: isHtmlBoard(board) ? htmlBoardUrl(board) : boardUrl(board),
        checkedAt: listing.checkedAt, pages: listing.pages,
        total: listing.total, listed: listing.entries.length, missing: listing.missing, incomplete: listing.incomplete,
        restricted: listing.restricted ?? 0, untitled: listing.untitled ?? 0, deleted: listing.deleted ?? 0,
        bodyRead, bodyOcrRead, bodyFailed: attempted.length - bodyRead - bodyOcrRead,
        attachments: details.reduce((sum, item) => sum + attachmentCount(item), 0),
        attachmentsAreMinimum: isHtmlBoard(board),
        attachmentsInAttemptedPosts: attempted.reduce((sum, item) => sum + attachmentCount(item), 0),
        attachmentsRead: details.reduce((sum, { detail }) => sum + (detail?.document?.attachmentsRead ?? 0), 0),
        imagesRead: details.reduce((sum, { detail }) => sum + (detail?.document?.imagesRead ?? 0), 0),
      }];
    });
  }

  async function refresh(signal: AbortSignal, { readBodies = true } = {}) {
    const catalog = await load();
    catalog.listings = await parallel(campusBoards, 4, board => scanBoard(board, signal, api.list));
    signal.throwIfAborted();
    await save(catalog);
    if (!readBodies) return summary(catalog);
    const queue = catalog.listings.flatMap(listing => {
      const board = boardById.get(listing.boardId)!;
      const entry = listing.entries.filter(entry => {
        const checked = catalog.details[keyOf(entry)];
        const retryAfter = checked?.document?.bodyRead && !checked.document.retryAttachments ? 24 * 60 * 60_000 : freshFor;
        return !recentEnough(checked, entry, retryAfter);
      }).sort((a, b) => b.modified.localeCompare(a.modified))[0];
      const attempted = listing.entries.filter(row => catalog.details[keyOf(row)]?.modified === row.modified).length;
      return entry ? [{ board, entry, attempted }] : [];
    }).sort((a, b) => a.attempted - b.attempted).slice(0, 10);
    await parallel(queue, 2, ({ board, entry }) => readOne(catalog, board, entry.id, signal, entry));
    signal.throwIfAborted();
    await save(catalog);
    return summary(catalog);
  }

  async function direct(url: string, signal: AbortSignal) {
    const found = htmlNoticeLocation(url) ?? noticeLocation(url);
    if (!found) return undefined;
    const catalog = await load();
    const indexed = catalog.listings.find(listing => listing.boardId === found.board.id)?.entries.find(entry => entry.id === found.id);
    const document = await readOne(catalog, found.board, found.id, signal, indexed);
    await save(catalog);
    return document?.bundle ?? null;
  }

  async function search(query: string, signal: AbortSignal, scopeQuestion = query): Promise<CampusAnswer> {
    const catalog = await load();
    const { boards, terms, recent } = noticeScope(query, scopeQuestion);
    if (!boards.length) return { bundles: [], note: "요청한 학과의 별도 공지 게시판은 아직 앱에서 목록을 직접 확인할 수 없어요." };
    if (!terms.length && !recent) return { bundles: [], note: "남서울대 공지에서 찾을 사업명이나 주제를 더 구체적으로 적어 주세요." };
    const years = query.match(/20\d{2}/g) ?? [];
    const semesters = [...new Set([...query.matchAll(/(?<!\d)([12])\s*학기/g)].map(match => match[1]))];
    const semester = academicTerm(query, true)?.semester ?? (semesters.length === 1 ? semesters[0] : undefined);
    const keyword = [...terms].sort((a, b) => b.length - a.length)[0];
    const groups = new Map<string, Board[]>();
    for (const board of boards) {
      const key = isHtmlBoard(board) ? String(board.id) : board.host;
      const group = groups.get(key) ?? [];
      group.push(board);
      groups.set(key, group);
    }
    const remote = await parallel([...groups.values()], 2, async group => {
      try { return (await api.list(group, 1, signal, keyword)).entries; }
      catch { signal.throwIfAborted(); return null; }
    });
    const matches = new Map(remote.flatMap(rows => rows ?? []).map(row => [keyOf(row), row]));
    const selected = new Set(boards.map(board => board.id));
    const indexed = catalog.listings.filter(listing => selected.has(listing.boardId))
      .flatMap(listing => listing.entries).map(entry => [keyOf(entry), entry] as const);
    const candidates = new Map([...indexed, ...matches]);
    const ranked = [...candidates.values()].map(entry => ({ entry,
      score: rank(entry, terms, years, semester, recent || matches.has(keyOf(entry))),
    })).filter(row => row.score >= 0).sort((a, b) => recent
      ? b.entry.posted.localeCompare(a.entry.posted) || b.entry.modified.localeCompare(a.entry.modified) || b.entry.id - a.entry.id
      : b.score - a.score || b.entry.modified.localeCompare(a.entry.modified)).slice(0, 4);
    const documents = await parallel(ranked, 2, ({ entry }) => {
      const board = boardById.get(entry.boardId)!;
      return readOne(catalog, board, entry.id, signal, entry);
    });
    if (ranked.length) await save(catalog);
    const bundles = documents.flatMap(doc => doc?.bundle.passages.length ? [doc.bundle] : []);
    const recentPosts = recent ? ranked.map(({ entry }, index) => {
      const board = boardById.get(entry.boardId)!;
      const document = documents[index];
      const url = document?.bundle.url ?? entry.linkedNotice ??
        (isHtmlBoard(board) ? htmlBoardUrl(board, entry.id) : boardUrl(board, entry.id));
      return { title: document?.bundle.title ?? entry.title, url, posted: document?.entry.posted || entry.posted,
        bodyRead: Boolean(document?.bodyRead) || hasBodyOcr(document), bundle: document?.bundle };
    }).sort((a, b) => b.posted.localeCompare(a.posted)) : undefined;
    const lost = ranked.length - bundles.length;
    const errors = remote.filter(rows => rows === null).length;
    const notes = [
      bundles.length ? "남서울대 공개 게시판에서 관련 원문 " + bundles.length + "건을 읽었어요." : "남서울대 공개 게시판에서 이 질문에 쓸 원문을 확보하지 못했어요.",
      lost ? "후보 " + lost + "건은 본문과 첨부를 확인하지 못했어요." : "",
      errors ? "일부 학교 게시판의 실시간 검색 응답을 받지 못했어요." : "",
    ];
    return { bundles, note: notes.filter(Boolean).join(" "), recentPosts };
  }

  async function latest(query: string, signal: AbortSignal) {
    const { boards, recent } = noticeScope(query);
    if (!recent || !boards.length) return undefined;
    const answer = await search(query, signal);
    return { ...answer, scope: boards.map(board => board.name).join(" · ") };
  }

  return { refresh, direct, search, latest, status: async () => summary(await load()) };
}

export type CampusCatalog = ReturnType<typeof createCampusCatalog>;
