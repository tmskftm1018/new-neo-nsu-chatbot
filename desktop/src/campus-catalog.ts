import {intentOf} from "./turn-plan.ts";
import type {PreparedNotice} from "./auto-notices.ts";
import { indexedOriginalFirst, sameIndexedOriginalBody } from "./indexed-original-priority.ts";
import { completeStoredNoticeListing, verifiedStoredNoticeBody } from "./campus-stored-original.ts";
import { measureCampusCoverage } from "./campus-catalog-coverage.ts";
import type { CoverageInput } from "./campus-catalog-coverage.ts";
import type {UnifiedBudget} from "./unified-contract.ts";
import {NativeNoticeReadError} from "./native-notice-proof.ts";
import { makeRetrievalProfile } from "./retrieval-evidence.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { noticeScopeGuard } from "./notice-scope.ts";
import { htmlVersion } from "./html-tables.ts";
import { titleMatches } from "./semantic-search.ts";
import { titleText } from "./vector-format.ts";
import { alternateTopic, gapScore, gapsFor } from "./investigation.ts";
import type { Investigation } from "./investigation.ts";
import { AppError } from "./providers.ts";
import { needsMore, planQuestion, questionFocus } from "./question-plan.ts";
import { extendBodyIndex, extendHtmlBodyIndex, matchesBodyHint, readBodyIndex } from "./body-index.ts";
import { anchorHits, bodyKeys, bodyMatcher, imageKeys, noticeAnchors } from "./retrieval.ts";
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
import { isStructuredFile } from "./notice-attachment-result.ts";

type Board = (typeof nsuBoards)[number] | HtmlBoard;
type Listing = {
  boardId: number; checkedAt: string; total: number | null; entries: NsuEntry[];
  missing: number | null; incomplete: boolean; pages: number;
  outsideNumbering?: number; lastAttemptFailed?: boolean;
  restricted?: number; untitled?: number; deleted?: number;
};
type Detail = { textOnlyScans?: number; fetchedAt: string; modified: string; document?: NsuDocument };
type Catalog = { keywords?: Record<string,{modified:string; text:string; ocr?:string}>; listings: Listing[]; details: Record<string, Detail> };
export type RecentPost = { title: string; url: string; posted: string; bodyRead: boolean; bundle?: Bundle };
type CampusAnswer = { cacheOnly?:boolean; more?:boolean; bundles: Bundle[]; note?: string; recentPosts?: RecentPost[] };
type SearchOptions = {
  acceptsBody?:Reader["acceptsBody"];
  verifyCachedBody?:NonNullable<Reader["acceptsBody"]>;
  preferNamed?:boolean;
  boardIds?: readonly number[];
  // Extend to a small number of exact, indexed title matches only. Never
  // broadcast a student's query across the entire department catalogue.
  discoverTitles?: (entry:NsuEntry)=>boolean;
  discoveryScore?: (entry:NsuEntry)=>number;
  keyword?: string;
  accepts?: (entry: NsuEntry, indexedBodyHit?:boolean, semanticHit?:boolean) => boolean;
  exclude?: ReadonlySet<string>;
  listCandidates?: boolean;
  // Scope a public-service question against all candidate titles before opening attachments.
  methodOnly?: boolean;
  narrowTitles?: (entries:NsuEntry[]) => ((entry:NsuEntry)=>boolean) | undefined;
  // For resolvers that only use the newest eligible period, select it before OCR.
  periodOrder?: (entry: NsuEntry) => number;
  intent?: string;
  run?: Investigation;
  unifiedBudget?:UnifiedBudget;
  unifiedRevision?:(entry:NsuEntry)=>boolean;
  unifiedFields?:string[];
};
type Source = {
  list: (boards: readonly Board[], page: number, signal: AbortSignal, keyword?: string) => ReturnType<typeof listNsuNotices>;
  read: (board: Board, id: number, reader: Reader, signal: AbortSignal, entry?: NsuEntry) => Promise<NsuDocument>;
  readTrialBody?: (board:Board,entry:NsuEntry,reader:Reader,signal:AbortSignal)=>Promise<NsuDocument>;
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
  async readTrialBody(board,entry,reader,signal){
    if(!isHtmlBoard(board))return readNsuNotice(board,entry.id,reader,signal,entry);
    const doc=await readHtmlNotice(board,entry.id,reader,signal,entry,undefined,true);
    return {...doc,bundle:{...doc.bundle,passages:doc.bundle.passages.map(p=>({...p,postedAt:doc.entry.posted,modifiedAt:doc.entry.modified,board:board.name}))}};
  },
};
// The pilot is deliberately restricted to the original public body, not
// PDF, image, user documents, OCR, attachments or account lookups.
const bodyReader:Reader={read:async()=>null,image:async()=>undefined,localPdf:async()=>[]};
const campusBoards: readonly Board[] = [...htmlBoards, ...nsuBoards];
const freshFor = 10 * 60_000;
const revalidatedFor = 24 * 60 * 60_000;
const cachedListingFor = 10 * 60_000;
const statusQuery = /최근|최신|현재|오늘|지금|이번|다음|바뀌|변경|정정|연장|취소|재공고|올해|신청할\s*수|가능|마감\s*됐|접수\s*중|언제\s*까지\s*신청|비교|첨부|예외|제외/;
const revisionTitle=/정정|수정|변경|연장|취소|재공고|폐지|추가\s*모집/;

function ageIsFresh(value:string, now:number, ttl:number) {
  const age=now-Date.parse(value);
  return age >= 0 && age < ttl;
}

function historicalQuestion(query:string, now:number) {
  const years=[...new Set(query.match(/(?<!\d)20\d{2}(?=\s*(?:학년도|년))/g)??[])];
  const year=Number(new Intl.DateTimeFormat("en",{timeZone:"Asia/Seoul",year:"numeric"}).format(now));
  return years.length===1 && Number(years[0])<year && !statusQuery.test(query);
}

// Reuse expensive OCR/PDF results only after seeing the same public CMS
// revision in the current response. HTML board dates are often only day-precise.
function reusableVersion(board:Board, row:NsuEntry, doc:NsuDocument){
  const previous=doc.entry;
  const deferred=doc.attachmentResults?.filter(f=>f.state==="fields-deferred").length??0;
  return !isHtmlBoard(board) && /\d{2}:\d{2}:\d{2}/.test(row.modified) &&
    row.id===previous.id && row.boardId===previous.boardId && row.title===previous.title &&
    row.posted===previous.posted && row.modified===previous.modified &&
    (row.attachments===undefined || row.attachments===doc.attachments) &&
    !doc.retryAttachments && doc.attachments===doc.attachmentsRead+deferred && doc.bundle.passages.length>0 &&
    !doc.bundle.notices.some(n=>/미확인|못했|실패/.test(n));
}
const keyOf = (row: { boardId: number; id: number }) => row.boardId + ":" + row.id;
const boardById = new Map(campusBoards.map(board => [board.id, board]));
function entryUrl(entry: NsuEntry) {
  const board = boardById.get(entry.boardId)!;
  return entry.linkedNotice ?? (isHtmlBoard(board) ? htmlBoardUrl(board, entry.id) : boardUrl(board, entry.id));
}
const newest = (a: NsuEntry, b: NsuEntry) =>
  b.posted.localeCompare(a.posted) || b.modified.localeCompare(a.modified) || b.id - a.id;
const empty = (): Catalog => ({ listings: [], details: {} });
const ignored = new Set(["남서울대학교", "남서울대", "학교", "공지", "공지사항", "공고", "최근", "최신", "교내", "일반공지", "학술공지",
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
    outsideNumbering: [...entries.values()].filter(row => !excluded.has(row.id) && !normalIds.has(row.id)).length,
    pages, missing, incomplete: incomplete || missing !== 0, ...counts,
  };
}

function recentEnough(detail: Detail | undefined, entry: NsuEntry, period: number) {
  return detail?.modified === entry.modified && ageIsFresh(detail.fetchedAt,Date.now(),period) &&
    !detail.document?.attachmentResults?.some(file => (file.state === "unsupported" && isStructuredFile(file.name)) ||
      (file.pdfPageCount && file.scannedPages === undefined && file.state !== "limit" && (file.pagesRead ?? 0) < file.pdfPageCount));
}

function extractTerms(query: string) {
  return [...new Set(normalized(query).match(/[\p{L}][\p{L}\p{N}]{1,}/gu) ?? [])]
    .map(word => word.replace(/(?:까지|에서|만|이랑|인가요|인가|은|는|이|가|을|를|의|에)$/, ""))
    .filter(word => word.length >= 2 && !ignored.has(word)).slice(0, 10);
}

function rank(entry: NsuEntry, terms: string[], years: string[], semester: string | undefined, remote: boolean) {
  const title = compact(entry.title);
  const term = academicTerm(entry.title, true);
  const abbreviated = entry.title.match(/^(?:\[[^\]]{1,20}\]\s*)?(\d{2})\s*-\s*[12]\s*학기/);
  const titleYears: string[] = entry.title.match(/20\d{2}/g) ?? (abbreviated ? ["20"+abbreviated[1]] : []);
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
  const asksLibraryBoard = /도서관|열람실|도서대출/.test(scopeQuestion);
  const mainKind=[{id:2,test:/학사\s*(?:공지|게시판)/},{id:3,test:/장학\s*(?:공지|게시판)/},
    {id:782,test:/비교과\s*(?:공지|게시판)/},{id:1,test:/일반\s*(?:공지|게시판)/}]
    .filter(({test})=>test.test(scopeQuestion));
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
  if (terms.includes("수강철회")) terms.push("수강과목철회");
  const recent = !terms.length && /공지|공고|게시판|소식/.test(query) &&
    (locations.length > 0 || asksAdmissionBoard || asksLibraryBoard || /최신|최근/.test(query));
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
    : mainKind.length===1 ? nsuBoards.filter(board=>board.id===mainKind[0].id)
      : nsuBoards.filter(board => board.host === "www.nsu.ac.kr" || (!recent && board.host === "cs.nsu.ac.kr"));
  return { boards, terms, recent };
}

export function createCampusCatalog(directory: string | undefined, reader: Reader, api: Source = source,
  prepared?:()=>PreparedNotice[]) {
  // Reuse successful first-page reads only inside one investigation. Never
  // share a rejected lookup, an abort signal or a snapshot across questions.
  const lists=new WeakMap<Investigation,Map<string,NsuEntry[]>>();
  const supplemental = new WeakMap<Investigation,number>();
  const path = directory ? join(directory, "nsu-notices.json") : undefined;
  let memory = empty();
  let bodyIndex: Awaited<ReturnType<typeof readBodyIndex>> | undefined;
  const bulk = async () => bodyIndex ??= await readBodyIndex(directory);
  const currentHint = (entry: NsuEntry) => {
    const hint = bodyIndex?.[keyOf(entry)];
    return matchesBodyHint(entry,hint) ? hint : undefined;
  };

  async function load(): Promise<Catalog> {
    if (!path) return { keywords: {...memory.keywords}, listings: memory.listings, details: { ...memory.details } };
    try {
      const saved: Catalog = JSON.parse(await readFile(path, "utf8"));
      if (Array.isArray(saved.listings) && saved.details && typeof saved.details === "object") return saved;
    } catch { /* A missing or unreadable index can be rebuilt from the public board. */ }
    return empty();
  }

  async function save(catalog: Catalog) {
    const details = Object.entries(catalog.details).sort((a, b) => b[1].fetchedAt.localeCompare(a[1].fetchedAt));
    // Keep searchable terms for listed posts beyond the full-document cache.
    // An updated/deleted entry cannot inherit its old terms.
    const keywords = catalog.keywords ?? {};
    const live = new Map(catalog.listings.flatMap(listing => listing.entries.map(entry => [keyOf(entry), entry.modified] as const)));
    for (const key of Object.keys(keywords)) if (live.get(key) !== keywords[key].modified) delete keywords[key];
    for (const [key, detail] of details) {
      if (!detail.document || live.get(key)!==detail.modified || keywords[key]) continue;
      const text = bodyKeys(detail.document.bundle.passages).slice(0,1500);
      const ocr = imageKeys(detail.document.bundle.passages) || undefined;
      if (text || ocr) keywords[key] = {modified:detail.modified,text,ocr};
    }
    if (!path || !directory) {
      memory = { keywords, listings: catalog.listings, details: Object.fromEntries(details.slice(0, 32)) };
      return;
    }
    await mkdir(directory, { recursive: true });
    await writeFile(path + ".tmp", JSON.stringify({ keywords, listings: catalog.listings, details: Object.fromEntries(details.slice(0, 250)) }), { mode: 0o600 });
    await rename(path + ".tmp", path);
  }

  async function readOne(catalog: Catalog, board: Board, id: number, signal: AbortSignal, entry?: NsuEntry, live?: NsuEntry, run?:Investigation, methodOnly=false, acceptsBody?:Reader["acceptsBody"]) {
    const key = keyOf({ boardId: board.id, id });
    const prior = catalog.details[key];
    if (entry && prior?.document && prior.document.bundle.htmlVersion===htmlVersion && (!prior.textOnlyScans || methodOnly) && prior.document.entry.title===entry.title && prior.document.entry.posted===entry.posted &&
        (entry.attachments===undefined || entry.attachments===prior.document.attachments) &&
        recentEnough(prior, entry, live && reusableVersion(board,live,prior.document)?revalidatedFor:freshFor)) {
      if(run) {
        run.stats.reused=(run.stats.reused??0)+1;
        if(prior.textOnlyScans)run.stats.pdfTextOnly=(run.stats.pdfTextOnly??0)+prior.textOnlyScans;
      }
      return prior.document;
    }
    if(run) run.stats.stage="공지 본문과 첨부 자료를 읽고 있어요";
    const fetchedAt = new Date().toISOString();
    try {
      let textOnlyScans=0;
      const selectedReader:Reader = methodOnly && !isHtmlBoard(board) ? {
        ...reader,
        async read(url,label,abort,permit) {
          const textOnly=/\.pdf$/i.test(label);
          const file=await reader.read(url,label,abort,permit,textOnly);
          if(textOnly && file?.pdfScannedPages) textOnlyScans++;
          return file;
        },
      } : reader;
      const document = await api.read(board, id, acceptsBody?{...selectedReader,acceptsBody}:selectedReader, signal, entry);
      // A body-only result must never displace a previously cached complete
      // document or satisfy a future request for a PDF, image or HWP.
      if(document.bodyOnly){
        if(run)run.stats.filesSkipped=(run.stats.filesSkipped??0)+document.attachments;
        return document;
      }
      if(run && textOnlyScans) run.stats.pdfTextOnly=(run.stats.pdfTextOnly??0)+textOnlyScans;
      if (catalog.keywords) delete catalog.keywords[key];
      catalog.details[key] = { fetchedAt, modified: document.entry.modified, document, textOnlyScans: textOnlyScans || undefined };
      return document;
    } catch {
      signal.throwIfAborted();
      if (catalog.keywords) delete catalog.keywords[key];
      catalog.details[key] = { fetchedAt, modified: entry?.modified ?? "" };
      return undefined;
    }
  }

  function imageCandidate(catalog: Catalog, entry: NsuEntry) {
    const hint = currentHint(entry);
    const prior = catalog.details[keyOf(entry)];
    const local = catalog.keywords?.[keyOf(entry)];
    return hint?.image && !hint.text && !hint.ocr && !(local?.modified === entry.modified && local.ocr) &&
      !recentEnough(prior, entry, 24 * 60 * 60_000);
  }

  async function summary(catalog: Catalog): Promise<CampusBoardStatus[]> {
    await bulk();
    return catalog.listings.flatMap(listing => {
      const board = boardById.get(listing.boardId);
      if (!board) return [];
      const details = listing.entries.map(entry => ({ entry, detail: catalog.details[keyOf(entry)] }))
        .map(({ entry, detail }) => detail && detail.modified === entry.modified ? { entry, detail } : { entry, detail: undefined });
      const attempted = details.filter(({ detail }) => detail);
      const bodyRead = attempted.filter(({ detail }) => detail?.document?.bodyRead).length;
      const bodyOcrRead = attempted.filter(({ detail }) => !detail?.document?.bodyRead && hasBodyOcr(detail?.document)).length;
      const checkedBody = (entry:NsuEntry) => Boolean(currentHint(entry) ||
        catalog.keywords?.[keyOf(entry)]?.modified===entry.modified ||
        catalog.details[keyOf(entry)]?.document?.entry.modified===entry.modified);
      const attachmentCount = ({ entry, detail }: (typeof details)[number]) => Math.max(entry.attachments ?? 0, detail?.document?.attachments ?? 0);
      return [{
        name: board.name, url: isHtmlBoard(board) ? htmlBoardUrl(board) : boardUrl(board),
        checkedAt: listing.checkedAt, pages: listing.pages,
        total: listing.total, listed: listing.entries.length, missing: listing.missing, incomplete: listing.incomplete,
        restricted: listing.restricted ?? 0, untitled: listing.untitled ?? 0, deleted: listing.deleted ?? 0,
        bodyRead, bodyOcrRead, bodyFailed: attempted.length - bodyRead - bodyOcrRead,
        attachments: details.reduce((sum, item) => sum + attachmentCount(item), 0),
        attachmentsAreMinimum: isHtmlBoard(board),
        indexedBodies: listing.entries.filter(entry => {
          const local = catalog.keywords?.[keyOf(entry)];
          return currentHint(entry)?.text || currentHint(entry)?.ocr || (local?.modified === entry.modified && (local.text || local.ocr));
        }).length,
        indexedImages: listing.entries.filter(entry => {
          const local = catalog.keywords?.[keyOf(entry)];
          return currentHint(entry)?.ocr || (local?.modified === entry.modified && local.ocr);
        }).length,
        remainingImages: listing.entries.filter(entry => imageCandidate(catalog, entry)).length,
        remainingBodies: listing.entries.filter(entry=>!checkedBody(entry)).length,
        remainingBulkBodies: isHtmlBoard(board)?0:listing.entries.filter(entry=>!checkedBody(entry)).length,
        outsideNumbering: listing.outsideNumbering, lastAttemptFailed: listing.lastAttemptFailed,
        attachmentsInAttemptedPosts: attempted.reduce((sum, item) => sum + attachmentCount(item), 0),
        attachmentsRead: details.reduce((sum, { detail }) => sum + (detail?.document?.attachmentsRead ?? 0), 0),
        imagesRead: details.reduce((sum, { detail }) => sum + (detail?.document?.imagesRead ?? 0), 0),
      }];
    });
  }

  async function indexBatch(catalog: Catalog, signal: AbortSignal, limit: number) {
    if (!directory || api !== source) return;
    const result = await extendBodyIndex(directory, catalog.listings, signal, limit);
    bodyIndex = result.rows;
    signal.throwIfAborted();
    return result;
  }

  // Not called from initial sync or a student question. Operators may
  // invoke this bounded lane deliberately on a copy of an existing profile.
  async function refreshHtmlBodyHints(signal:AbortSignal){
    if(!directory||api!==source)return;
    const catalog=await load();
    const result=await extendHtmlBodyIndex(directory,catalog.listings,signal);
    bodyIndex=result.rows;
    return {processed:result.processed,failed:result.failed};
  }

  async function refresh(signal: AbortSignal, { readBodies = true, task = "all" }: {
    readBodies?: boolean; task?: "all" | "bodies" | "images";
  } = {}) {
    const catalog = await load();
    if (task === "bodies") {
      const batch = await indexBatch(catalog, signal, 10);
      if (batch?.failed && batch.failed === batch.processed) throw new AppError("학교 게시판에서 본문을 읽지 못했어요. 잠시 후 다시 시도해 주세요.");
      return summary(catalog);
    }
    if (task === "images") {
      await bulk();
      const queue = catalog.listings.flatMap(l => l.entries).filter(entry => imageCandidate(catalog, entry)).sort(newest).slice(0, 4);
      try {
        await parallel(queue, 2, entry => readOne(catalog, boardById.get(entry.boardId)!, entry.id, signal, entry));
      } finally { await save(catalog); }
      return summary(catalog);
    }
    const previous = new Map(catalog.listings.map(listing => [listing.boardId, listing]));
    catalog.listings = (await parallel(campusBoards, 4, board => scanBoard(board, signal, api.list))).map(listing => {
      const prior = previous.get(listing.boardId);
      // A failed refresh must not discard the last good index. Keep its timestamp.
      return listing.pages === 0 && prior ? { ...prior, incomplete: true, lastAttemptFailed: true } : listing;
    });
    signal.throwIfAborted();
    await save(catalog);
    if (!readBodies) return summary(catalog);
    await indexBatch(catalog, signal, 4);
    const queue = catalog.listings.flatMap(listing => {
      const board = boardById.get(listing.boardId)!;
      const entry = listing.entries.filter(entry => {
        const checked = catalog.details[keyOf(entry)];
        const retryAfter = checked?.document?.bodyRead && !checked.document.retryAttachments ? 24 * 60 * 60_000 : freshFor;
        return Boolean(checked?.textOnlyScans) || !recentEnough(checked, entry, retryAfter);
      }).sort((a, b) => b.modified.localeCompare(a.modified))[0];
      const attempted = listing.entries.filter(row => catalog.details[keyOf(row)]?.modified === row.modified).length;
      return entry ? [{ board, entry, attempted }] : [];
    }).sort((a, b) => a.attempted - b.attempted).slice(0, 10);
    const images = catalog.listings.flatMap(l => l.entries).filter(entry => imageCandidate(catalog, entry))
      .filter(entry => !queue.some(item => keyOf(item.entry) === keyOf(entry))).sort(newest).slice(0, 2);
    const batch = [...queue, ...images.map(entry => ({ board: boardById.get(entry.boardId)!, entry }))];
    try {
      await parallel(batch, 2, ({ board, entry }) => readOne(catalog, board, entry.id, signal, entry));
      signal.throwIfAborted();
    } finally { await save(catalog); }
    return summary(catalog);
  }

  // Archive-only requests never call the list, detail or provider clients.
  // Only indexed first-party documents with matching versions may be used.
  async function savedLinks(topic:string,signal:AbortSignal){
    const tokens=noticeAnchors(topic).map(t=>t.replace(/(?:이나|나)$/,"")).filter(term=>term.length>=2&&!/^(?:자료|저장|공지|확인|최근|최신|어디|언제|방법|발급|신청|자격|대상|서류|보고|뽑아|진행됐어)$/.test(term));
    // Older parser versions and title-only listings may still guide the
    // student to a public page. They cannot establish any of its facts.
    if(!tokens.length||/https?:|@|\d{6,}|학번|명단|개인정보|비공개/.test(topic))return [];
    const data=await load();
    signal.throwIfAborted();
    const admission=/정시|수시|대입|입학처|입시|모집\s*요강/.test(topic)&&!/대학원/.test(topic);
    const guarded=admission||relatedDepartments(topic).length||/도서관|생활관|기숙사|(?:일반|학사|장학|비교과)\s*(?:공지|게시판)/.test(topic);
    const allowed=new Set(noticeScope(admission?"입학처 "+topic:topic).boards.map(b=>b.id));
    const guard=noticeScopeGuard(topic);
    const stage=topic.match(/정시|수시/)?.[0];
    const actions=[...new Set(topic.match(/신청|제출|모집|등록|발급|수강|신고|취소|연장/g)??[])];
    const minimum=tokens.length===1&&/^(?:복학|휴학|전과|편입|수시|정시|졸업)$/.test(tokens[0])?2:3;
    const ranked=data.listings.filter(l=>boardById.has(l.boardId)&&(!guarded||allowed.has(l.boardId))).flatMap(l=>l.entries
      .filter(e=>e.boardId===l.boardId&&Number.isSafeInteger(e.id)&&e.id>0&&!e.linkedNotice&&
        typeof e.title==="string"&&!/명단|비공개|비밀글/.test(e.title)&&(!stage||e.title.includes(stage))&&
        tokens.some(t=>compact(e.title).includes(compact(t)))&&guard.validTitle(e.title)&&
        (!guard.term||academicTerm(e.title,true)?.semester===guard.term.semester)&&
        campusPostingTime(e.posted)<=Date.now()&&(guard.year?e.title.includes(guard.year)||e.posted.startsWith(guard.year):
          Date.now()-campusPostingTime(e.posted)<366*86400000))
      .map(e=>({e,weight:tokens.reduce((v,t)=>v+(compact(e.title).includes(compact(t))?t.length:0),0)})))
      .filter(r=>r.weight>=minimum&&(allowed.has(r.e.boardId)||r.weight>=5))
      .sort((a,b)=>b.weight-a.weight||Number(allowed.has(b.e.boardId))-Number(allowed.has(a.e.boardId))||newest(a.e,b.e));
    // Match the requested action as well as the topic. A passing mention
    // of a student group in an unrelated announcement is not a service link.
    const strongest=ranked[0]?.weight;
    const primary=ranked.filter(r=>r.weight===strongest);
    const exact=primary.filter(({e})=>actions.some(a=>tokens.some(t=>compact(e.title)
      .replace(/(?:제?\d+차|추가|연장|정정|수정|재공고)/g,"").includes(compact(t+a)))));
    const targeted=primary.filter(({e})=>actions.some(a=>compact(e.title).includes(a)));
    const shortlist=exact.length?exact:targeted.length?targeted:primary;
    const seen=new Set<string>();
    return shortlist.filter(({e})=>{
      const key=compact(e.title.replace(/^\[공지\]\s*/,""));
      if(seen.has(key))return false;
      seen.add(key);return true;
    }).slice(0,3).map(({e})=>({label:e.title,url:entryUrl(e)}));
  }

  async function savedNotices(topic:string,signal:AbortSignal){
    signal.throwIfAborted();
    const data=await load();
    signal.throwIfAborted();
    const {boards}=noticeScope(topic);
    const allowed=new Set(boards.map(b=>b.id));
    const guard=noticeScopeGuard(topic);
    const hits:{bundle:Bundle;fetchedAt:string}[]=[];
    const now=Date.now();
    for(const listing of data.listings){
      if(!allowed.has(listing.boardId))continue;
      for(const entry of listing.entries){
        if(entry.boardId!==listing.boardId||entry.linkedNotice||!guard.validTitle(entry.title))continue;
        const detail=data.details[keyOf(entry)];
        const doc=detail?.document;
        if(!doc||!doc.bodyRead||doc.retryAttachments||doc.bodyOnly||detail.textOnlyScans||
            !recentEnough(detail,entry,45*86400000)||doc.entry.title!==entry.title||
            doc.entry.id!==entry.id||doc.entry.boardId!==entry.boardId||doc.entry.modified!==entry.modified||
            doc.entry.posted!==entry.posted||campusPostingTime(entry.posted)>now||
            doc.bundle.htmlVersion!==htmlVersion||doc.bundle.url!==entryUrl(entry)||
            doc.bundle.title!==entry.title||!guard.validBundle(doc.bundle))continue;
        hits.push({bundle:doc.bundle,fetchedAt:detail.fetchedAt});
      }
    }
    return hits;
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

  async function search(query: string, signal: AbortSignal, scopeQuestion = query, options?: SearchOptions): Promise<CampusAnswer> {
    const catalog = await load();
    const { boards: scopedBoards, terms, recent } = noticeScope(query, scopeQuestion);
    // A search may discover other boards later. Exact-title priority never
    // promotes an original outside the question's explicitly declared route.
    const initialScope = new Set(scopedBoards.map(board=>board.id));
    if (options?.discoverTitles && !options.boardIds && !relatedDepartments(scopeQuestion).length &&
        !/입학처|도서관|생활관|기숙사|학과|대학원/.test(scopeQuestion)) {
      const score=options.discoveryScore;
      const ids = catalog.listings.flatMap(l => l.entries.filter(options.discoverTitles!))
        .map(entry=>({entry,weight:score?.(entry)??0}))
        .sort((a,b)=>b.weight-a.weight||newest(a.entry,b.entry)).map(row=>row.entry);
      for (const id of [...new Set(ids.map(r=>r.boardId))].slice(0,3)) {
        const board=boardById.get(id);
        if(board && !scopedBoards.includes(board)) scopedBoards.push(board);
      }
    }
    const boards = options?.boardIds ? scopedBoards.filter(board => options.boardIds!.includes(board.id)) : scopedBoards;
    if (!boards.length) return { bundles: [], note: "요청한 학과의 별도 공지 게시판은 아직 앱에서 목록을 직접 확인할 수 없어요." };
    if (!terms.length && !recent) return { bundles: [], note: "남서울대 공지에서 찾을 사업명이나 주제를 더 구체적으로 적어 주세요." };
    const intent=options?.intent ?? scopeQuestion;
    const guard=noticeScopeGuard(intent);
    const years = query.match(/20\d{2}/g) ?? (guard.year?[guard.year]:[]);
    const semesters = [...new Set([...query.matchAll(/(?<!\d)([12])\s*학기/g)].map(match => match[1]))];
    const semester = academicTerm(query, true)?.semester ?? (semesters.length === 1 ? semesters[0] : undefined);
    const ordered = [...terms].sort((a, b) => b.length - a.length);
    const focus = !recent && !options?.keyword ? questionFocus(query) : undefined;
    const profile=makeRetrievalProfile(intent,guard,ordered);
    const validTitle=(title:string)=>guard.validTitle(title)&&profile.acceptsTitle(title)&&
      (!guard.libraryRegular||!guard.term||profile.regular(title));
    const desired=options?.unifiedFields??planQuestion(intent).fields;
    const acceptsEntry=(entry:NsuEntry,body=false,semantic=false)=>
      !options?.accepts||options.accepts(entry,body,semantic)||
      // Generic notice topic rules may read '휴학생' as a request for a
      // separate leave-of-absence notice. An exact sponsor and type are
      // stronger identity for the ordinary named-program route only.
      (options.preferNamed&&!options.keyword&&!options.narrowTitles&&!options.listCandidates&&
        profile.exactScholarship(entry.title)&&profile.confident(entry));
    const moreEvidence=(found:Bundle[])=>needsMore(intent,found)||
      (profile.requiresSameDocument&&!found.some(profile.completeTyped));
    const keyword = options?.keyword ?? guard.named?.keyword ?? (guard.libraryRegular ? "운영" : undefined) ?? focus ?? ordered[0];
    const lexicalAnchors=noticeAnchors(focus??query);
    const alternative = !recent && !guard.libraryRegular && !options?.keyword && !options?.exclude?.size
      ? [...lexicalAnchors,...planQuestion(query).topics,...ordered].find(key =>
          /^[가-힣A-Za-z]{2,18}$/.test(key)&&compact(key)!==compact(keyword??"")&&
          (!keyword||!compact(keyword).includes(compact(key))||/[\s·()-]/.test(keyword))&&
          !/^(?:신청|마감|제출|알려|어디|방법|대상|필요한|문의|연락처|장소|기간|시간|프로그램)$/.test(key))
      : undefined;
    const groups = new Map<string, Board[]>();
    for (const board of boards) {
      const key = isHtmlBoard(board) ? String(board.id) : board.host;
      const group = groups.get(key) ?? [];
      group.push(board);
      groups.set(key, group);
    }
    let queriedGroups = [...groups.values()];
    const run = options?.run;
    const trace=run&&(run.stats.sourceDiscovery??={boardScopes:0,indexedWithBody:0,listedCandidates:0,opened:0,
      acceptedBodies:0,keywordRetries:0});
    if(trace)trace.boardScopes+=boards.length;
    // Prepare local candidates and versioned search hints before the live
    // list request. Live results still govern revision/freshness.
    const selected = new Set(boards.map(board => board.id));
    const indexed = catalog.listings.filter(listing => selected.has(listing.boardId))
      .flatMap(listing => listing.entries).map(entry => [keyOf(entry), entry] as const);
    // Pre-analysis is a discovery signal only. It never supplies a citation
    // or upgrades a partial first page to an audited listing.
    const preparedRows=new Map<string,PreparedNotice>();
    const indexedByKey=new Map(indexed);
    if(prepared&&!options?.unifiedBudget&&!recent){
      for(const row of prepared()){
        const e=row.entry, key=keyOf(e), prior=indexedByKey.get(key);
        if(!selected.has(e.boardId)||prior&&prior.modified>e.modified)continue;
        preparedRows.set(key,row);
        indexedByKey.set(key,e);
      }
      if(preparedRows.size)indexed.splice(0,indexed.length,...indexedByKey);
    }
    const storedCorpus=new Map<string,string>();
    const unifiedBudget=options?.unifiedBudget;
    if(unifiedBudget&&options?.unifiedRevision&&indexed.some(([,entry])=>options.unifiedRevision!(entry)))unifiedBudget.possibleRevision=true;
    const hintText=(entry:NsuEntry,key:string)=>{
      const local=catalog.keywords?.[key], hint=currentHint(entry);
      const body=hint?hint.text+" "+(hint.ocr??""):"";
      const extra=local?.modified===entry.modified?local.text+" "+(local.ocr??""):"";
      const auto=preparedRows.get(key);
      const hintAuto=auto&&auto.entry.title===entry.title&&auto.entry.modified===entry.modified?auto.hint:"";
      return [hintAuto,body,extra].filter(Boolean).join(" ");
    };
    if (!recent) {
      await bulk();
      signal.throwIfAborted();
      for(const [key,e] of indexed){
        if(!validTitle(e.title))continue;
        const text=hintText(e,key);
        if(text)storedCorpus.set(key,text);
      }
    }
    if(trace)trace.indexedWithBody+=storedCorpus.size;
    const now=Date.now();
    const stable=!recent&&!unifiedBudget&&!options?.exclude?.size&&!options?.periodOrder&&
      !intentOf(intent).current&&!statusQuery.test(intent)&&!/운영|휴무|공지\s*목록|실시간|신청|등록|접수|공고일/.test(intent);
    const changedListing=[...preparedRows].some(([k,r])=>!catalog.listings.some(l=>l.boardId===r.entry.boardId&&
      l.entries.some(e=>keyOf(e)===k&&e.modified===r.entry.modified&&e.title===r.entry.title)));
    if(options?.verifyCachedBody && options.accepts && stable&&!changedListing){
      const listings=boards.map(board=>catalog.listings.find(row=>row.boardId===board.id));
      const fresh=listings.every(l=>l && completeStoredNoticeListing(l,now,cachedListingFor)&&
        l.entries.every(e=>e.boardId===l.boardId));
      if(fresh){
        const entries=listings.flatMap(l=>l!.entries);
        const eligible=entries.filter(e=>validTitle(e.title)&&options.accepts!(e)&&!options.exclude?.has(entryUrl(e)));
        const narrowed=options.narrowTitles?.(eligible);
        const matches=eligible.filter(e=>!narrowed||narrowed(e));
        // Be conservative about an amendment in these fresh scoped listings,
        // including one whose title did not pass the ordinary ranker.
        if(matches.length===1&&!revisionTitle.test(matches[0].title)&&!entries.some(e=>revisionTitle.test(e.title)
          && guard.validTitle(e.title) && (!years.length||years.some(y=>e.title.includes(y)||e.posted.startsWith(y))))){
          const [entry]=matches;
          const detail=catalog.details[keyOf(entry)];
          const doc=detail?.document;
          if(doc?.bodyRead && doc.entry.id===entry.id && doc.entry.boardId===entry.boardId &&
            doc.bundle.url===entryUrl(entry) && doc.bundle.title===entry.title && doc.entry.modified===entry.modified &&
            !doc.bodyOnly && !doc.retryAttachments && !doc.attachments && !entry.linkedNotice &&
            doc.bundle.htmlVersion===htmlVersion && doc.entry.title===entry.title && doc.entry.posted===entry.posted &&
            ageIsFresh(detail.fetchedAt,now,freshFor) && recentEnough(detail,entry,freshFor) &&
            campusPostingTime(entry.posted)<now && guard.validBundle(doc.bundle) && !doc.bundle.notices.length){
            signal.throwIfAborted();
            const complete=await options.verifyCachedBody(doc.bundle);
            signal.throwIfAborted();
            if(complete){
              if(run)run.stats.reused=(run.stats.reused??0)+1;
              if(trace)trace.acceptedBodies++;
              return {cacheOnly:true,bundles:[doc.bundle],
                recentPosts:[{title:doc.bundle.title,url:doc.bundle.url,posted:entry.posted,bodyRead:true,bundle:doc.bundle}]};
            }
          }
        }
      }
    }
    const lookup=async(group:Board[],term?:string,page=1)=>{
      signal.throwIfAborted();
      const id=JSON.stringify([group.map(b=>b.id),term,page]);
      const cached=run && lists.get(run)?.get(id);
      if(cached && run){
        run.stats.reusedLists=(run.stats.reusedLists??0)+1;
        return cached.slice();
      }
      if(unifiedBudget){
        if(unifiedBudget.possibleRevision||unifiedBudget.listRequests>=unifiedBudget.maxLists)return [];
        unifiedBudget.listRequests++;
      }
      const rows=(await api.list(group,page,signal,term)).entries;
      if(unifiedBudget&&options?.unifiedRevision&&rows.some(entry=>group.some(b=>b.id===entry.boardId)&&
        options.unifiedRevision!(entry)))unifiedBudget.possibleRevision=true;
      signal.throwIfAborted();
      if(run){
        if(!lists.has(run))lists.set(run,new Map());
        lists.get(run)!.set(id,rows.slice());
      }
      return rows;
    };
    // Use title identity/term before any retry. An irrelevant result with
    // the same literal noun does not satisfy the requested public scope.
    const exactRequestedTerm=(e:NsuEntry)=>{
      const term=academicTerm(e.title,true), posted=campusPostingTime(e.posted);
      return Boolean(guard.term&&options?.accepts&&options.keyword&&validTitle(e.title)&&
        term?.year===guard.term.year&&term.semester===guard.term.semester&&
        Number.isFinite(posted)&&posted<=Date.now());
    };
    const scoped=(e:NsuEntry)=>(profile.confident(e)||exactRequestedTerm(e))&&acceptsEntry(e)&&
      !options?.exclude?.has(entryUrl(e));
    const storedMatches=indexed.map(([,e])=>e).filter(scoped);
    if(!recent&&storedMatches.length&&queriedGroups.length>1&&!options?.listCandidates&&!options?.periodOrder){
      const boardStrength=new Map<number,number>();
      for(const e of storedMatches)boardStrength.set(e.boardId,Math.max(boardStrength.get(e.boardId)??0,profile.titleWeight(e.title)));
      const priority=(group:Board[])=>Math.max(...group.map(board=>boardStrength.get(board.id)??0));
      queriedGroups=queriedGroups.slice().sort((a,b)=>priority(b)-priority(a));
    }
    let localSupplemental=0;
    const reserveSupplemental=()=>{
      const used=run?supplemental.get(run)??0:localSupplemental;
      if(used>=4)return false;
      if(run)supplemental.set(run,used+1);else localSupplemental++;
      return true;
    };
    const retried=new Set<Board[]>();
    function inGroup(e:NsuEntry,group:Board[]){
      return group.some(b=>b.id===e.boardId);
    }
    function relevantPrimary(e:NsuEntry){
      const posted=campusPostingTime(e.posted);
      if(!validTitle(e.title)||!acceptsEntry(e)||options?.exclude?.has(entryUrl(e))||!Number.isFinite(posted)||posted>Date.now())return false;
      // Exact term/name guards retain their existing confidence rules.
      return scoped(e)||(!guard.named&&!guard.term&&!guard.libraryRegular&&
        lexicalAnchors.length>0&&anchorHits(e.title,lexicalAnchors)>=Math.min(options?.accepts?1:2,lexicalAnchors.length));
    }
    // Consult a fully covered board first. A single verified original
    // can avoid a redundant list call. A keyword hit alone never can.
    const storedGroups=new Set<Board[]>();
    const readyInGroup=(group:Board[])=>{
      if(changedListing||!stable||!desired.length||options?.listCandidates||!options?.preferNamed||!options.accepts||
          group.some(b=>isHtmlBoard(b)))return false;
      const covered=group.map(b=>catalog.listings.find(l=>l.boardId===b.id));
      if(!covered.every(l=>l&&completeStoredNoticeListing(l,now,cachedListingFor)&&
          l.entries.every(e=>e.boardId===l.boardId)))return false;
      const entries=covered.flatMap(l=>l!.entries);
      if(entries.some(e=>revisionTitle.test(e.title)&&guard.validTitle(e.title)&&
          lexicalAnchors.some(term=>compact(e.title).includes(compact(term)))))return false;
      const relevant=entries.filter(relevantPrimary);
      if(relevant.length!==1||revisionTitle.test(relevant[0].title))return false;
      const listed=relevant[0];
      const original=verifiedStoredNoticeBody({listed,asOf:now,window:freshFor,canonical:entryUrl(listed),
        detail:catalog.details[keyOf(listed)],titleOk:validTitle,bundleOk:guard.validBundle});
      return Boolean(original&&!moreEvidence([original]));
    };
    const remote=await parallel(queriedGroups,2,async group=>{
      if(readyInGroup(group)){
        storedGroups.add(group);
        if(run)run.stats.reusedLists=(run.stats.reusedLists??0)+1;
        // Indexed rows already participate below. Do not label them live.
        return [];
      }
      try{return (await lookup(group,keyword)).filter(e=>inGroup(e,group));}
      catch{signal.throwIfAborted();return null;}
    });
    const matches=new Map(remote.flatMap(rows=>rows??[]).map(row=>[keyOf(row),row]));
    const pickedGroups=queriedGroups.map((group,index)=>({group,index,rows:remote[index]}))
      .filter(({group,rows})=>!storedGroups.has(group)&&rows!==null&&!rows.some(relevantPrimary)&&
        (!storedMatches.some(e=>inGroup(e,group))||statusQuery.test(intent)));
    if(alternative&&!options?.listCandidates&&!options?.periodOrder){
      for(const {group} of pickedGroups.slice(0,2)){
        if(!reserveSupplemental())break;
        retried.add(group);
        if(trace)trace.keywordRetries++;
        try{
          const rows=(await lookup(group,alternative)).filter(e=>inGroup(e,group));
          for(const entry of rows)if(relevantPrimary(entry))matches.set(keyOf(entry),entry);
          if(rows.some(relevantPrimary))break;
        }catch{signal.throwIfAborted();}
      }
    }
    const primaryHasMatch=[...matches.values()].some(scoped);
    const archiveLookup=Boolean(guard.term&&options?.accepts&&options.keyword&&!guard.named&&!guard.libraryRegular);
    const explicitlyFocused=guard.named||guard.libraryRegular||archiveLookup||Boolean((guard.year||guard.term)&&focus);
    if (!unifiedBudget && !recent && !primaryHasMatch && explicitlyFocused && !options?.periodOrder && !options?.exclude?.size &&
      (!storedMatches.length||statusQuery.test(intent))) {
      const groups = queriedGroups.filter(group=>group.some(b=>selected.has(b.id)));
      const libraryGroups = groups.filter(group=>group.length===1 && isHtmlBoard(group[0]) && group[0].format==="library");
      const extra: {group:Board[];term:string|undefined;page:number}[]=[];
      if(guard.libraryRegular && libraryGroups.length){
        const [general]=libraryGroups;
        const exact=guard.term?guard.term.semester+"학기 운영":"학기 중 운영";
        // The title-only form may match a contiguous substring. Loosen the
        // query by one noun without loosening the scope checks on the result.
        const plain=guard.term?guard.term.semester+"학기":"이용안내";
        extra.push({group:general,term:exact,page:1},{group:general,term:plain,page:1},
          {group:general,term:plain,page:2},{group:general,term:keyword,page:2});
      }else{
        const orderedGroups=groups.map((group,i)=>({group,i,count:storedMatches.filter(e=>group.some(b=>b.id===e.boardId)).length}))
          .sort((a,b)=>b.count-a.count||a.i-b.i).slice(0,2);
        const alias=profile.alternateKeyword(keyword,storedMatches.map(e=>e.title).slice(0,8));
        for(const {group} of orderedGroups) if(!archiveLookup&&alias&&alias!==alternative)extra.push({group,term:alias,page:1});
        for(const {group} of orderedGroups) if(keyword)extra.push({group,term:keyword,page:2});
        for(const {group} of orderedGroups) if(archiveLookup&&keyword)extra.push({group,term:keyword,page:3});
      }
      for(const {group,term,page} of extra){
        if(!reserveSupplemental())break;
        signal.throwIfAborted();
        let added:NsuEntry[];
        try{added=await lookup(group,term,page);}catch{signal.throwIfAborted();continue;}
        for(const e of added)if(inGroup(e,group))matches.set(keyOf(e),e);
        if(added.some(e=>inGroup(e,group)&&scoped(e)))break;
      }
    }
    const unavailableBoards = new Set(queriedGroups.flatMap((group, index) => remote[index] === null ? group.map(board => board.id) : []));
    const recentlyRead = Object.values(catalog.details).flatMap(detail => {
      const entry = detail.document?.entry;
      return entry && unavailableBoards.has(entry.boardId) && recentEnough(detail, entry, freshFor)
        ? [[keyOf(entry), entry] as const] : [];
    });
    const candidates = new Map([...indexed, ...recentlyRead, ...matches]);
    if(trace)trace.listedCandidates+=matches.size;
    const corpus = storedCorpus;
    if(!recent)for (const [key,entry] of [...recentlyRead,...matches]) {
      const old=indexedByKey.get(key);
      if(old?.modified===entry.modified&&old.title===entry.title)continue;
      corpus.delete(key);
      if(!selected.has(entry.boardId)||!validTitle(entry.title))continue;
      const text=hintText(entry,key);
      if(text)corpus.set(key,text);
    }
    const { hits: byBody, relevant } = bodyMatcher(focus ?? query, corpus);
    const semanticPool = recent || options?.keyword || options?.periodOrder || options?.listCandidates || !run?.semantic
      ? [] : [...candidates.values()].filter(e=>{
        const posted = Date.parse(e.posted);
        return selected.has(e.boardId) && posted <= Date.now() &&
          (years.length || Date.now()-posted < 366*86400000) && rank(e,terms,years,semester,true)>=0;
      }).sort(newest);
    const similar = await titleMatches(run?.semantic,intent,semanticPool.map(e=>e.title));
    const semanticIds = new Set(semanticPool.filter(e=>similar.has(titleText(e.title))).map(keyOf));
    const eligible = [...candidates.values()].filter(entry => selected.has(entry.boardId) && validTitle(entry.title) &&
      acceptsEntry(entry,byBody.has(keyOf(entry)),semanticIds.has(keyOf(entry))) && !options?.exclude?.has(entryUrl(entry)));
    if(unifiedBudget)for(const entry of eligible)unifiedBudget.listed.add(keyOf(entry));
    const narrowed = options?.narrowTitles?.(eligible);
    const periodOrder = options?.periodOrder;
    const latestPeriod = periodOrder ? eligible.reduce((max, entry) => Math.max(max, periodOrder(entry)), -Infinity) : undefined;
    // Do not open new boards or add requests. In the already-scoped CMS
    // catalogue, a unique exact dated original may consume an existing
    // detail slot ahead of same-name variants. No effect on audits, lists,
    // recent/current queries, specialised passes or unified routing.
    const declaredAuthority=relatedDepartments(scopeQuestion).length===1||
      /(?:본교|남서울대(?:학교)?)\s*(?:비교과|일반|학사|장학)\s*(?:공지|게시판)/.test(scopeQuestion);
    const namedArchive=process.env.NEO_INDEXED_ORIGINAL_PRIORITY==="1"&&declaredAuthority&&!recent&&!unifiedBudget&&
      options?.preferNamed&&!options.keyword&&!options.listCandidates&&!periodOrder&&
      !options.narrowTitles&&!options.exclude?.size&&guard.named&&guard.year&&
      !/비교(?!과)|맞아|맞나요|전체|목록|최신|최근|현재|오늘|지금|이번|다음|정정|수정|추가\s*모집|연장|취소|후기|결과|합격자/.test(intent)
      ? {name:guard.named.officialName,year:guard.year,semester:guard.term?.semester,
         namedAccepts:guard.named.accepts,titleOk:validTitle}:undefined;
    const prioritised=namedArchive?indexedOriginalFirst({known:namedArchive,eligible:eligible.filter(e=>initialScope.has(e.boardId)),indexed:indexedByKey,
      participants:[...candidates.values()].filter(e=>initialScope.has(e.boardId)),
      canonical:e=>boardById.has(e.boardId)&&!e.linkedNotice?entryUrl(e):undefined,now:Date.now()}):undefined;
    // Try highly specific title matches before starting expensive OCR on
    // weak hits. Revision audits and broad listing queries keep their order.
    const anchors=options?.preferNamed && !recent && !narrowed && !options.keyword &&
      !options.listCandidates && !periodOrder && planQuestion(intent).fields.length &&
      !/정정|수정|추가|연장|변경|비교|전체|목록|최근/.test(intent)
      ? [...new Set((intent.match(/[가-힣A-Za-z]{3,}/g)??[]).map(w=>compact(w.replace(/(?:에서|으로|이랑|은|는|을|를|의|에)$/,"")))
        .filter(w=>w.length>=3&&!/남서울|학년도|장학금|학기|학과$|신청|알려|언제|어떻게|어디|공지|참여|프로그램|모집/.test(w)))]:[];
    const named=(entry:NsuEntry)=>{
      if(anchors.length<2)return false;
      const title=compact(entry.title);
      const hits=anchors.filter(w=>title.includes(w));
      return hits.length>=2 && hits.join("").length>=10;
    };
    const prefer=anchors.length>=2 && !eligible.some(e=>/정정|수정|추가|연장|변경|취소|재공고/.test(e.title)&&anchors.some(w=>compact(e.title).includes(w)));
    const affinity=(entry:NsuEntry)=>{
      if(lexicalAnchors.length<2||recent||options?.listCandidates||options?.keyword||periodOrder||
        /정정|수정|변경|연장|재공고|취소/.test(intent))return 0;
      return anchorHits(entry.title,lexicalAnchors)>=2 ? 2 : byBody.has(keyOf(entry)) ? 1 : 0;
    };
    const ranked = eligible.filter(entry => (!narrowed || narrowed(entry)) && (!periodOrder || periodOrder(entry) === latestPeriod)).map(entry => ({ entry,
      score: rank(entry, terms, years, semester, recent || matches.has(keyOf(entry)) || byBody.has(keyOf(entry)) || semanticIds.has(keyOf(entry)) || profile.confident(entry)),
      titleMatch: keyword && compact(entry.title).includes(compact(keyword)) ? 2
        : semanticIds.has(keyOf(entry)) ? 1.5 : Number(rank(entry, terms, years, semester, false) >= 0 || byBody.has(keyOf(entry))),
    })).filter(row => row.score >= 0).sort((a, b) =>
      (prioritised ? Number(keyOf(b.entry)===prioritised)-Number(keyOf(a.entry)===prioritised):0) ||
      (prefer ? Number(named(b.entry))-Number(named(a.entry)):0) ||
      (recent || options?.listCandidates&&!unifiedBudget || periodOrder ? 0 :
        affinity(b.entry)-affinity(a.entry) ||
        profile.titleWeight(b.entry.title)-profile.titleWeight(a.entry.title) ||
        gapScore(corpus.get(keyOf(b.entry))??"",desired)-gapScore(corpus.get(keyOf(a.entry))??"",desired)) ||
      (recent ? 0 : b.titleMatch - a.titleMatch) ||
      newest(a.entry, b.entry) || b.score - a.score).slice(0, recent ? 4 : 12);
    const documents: (NsuDocument | undefined)[] = [];
    const beforeRead=new Map(Object.entries(catalog.details));
    let readable = 0;
    const precise=prefer ? ranked.filter(r=>named(r.entry)).length : 0;
    let probing=precise>0 && precise<4;
    let wanted=probing?precise:4;
    let expanded = false;
    const supplementary = new Map<string,string>();
    const outsideScope=new Set<string>();
    while (readable < wanted) {
      if (documents.length >= ranked.length && (!run || expanded || recent)) break;
      signal.throwIfAborted();
      const batch = ranked.slice(documents.length,documents.length+wanted-readable);
      const results = await parallel(batch, 2, async ({entry}) => {
        if(trace)trace.opened++;
        const board=boardById.get(entry.boardId)!;
        let doc:NsuDocument|undefined;
        if(unifiedBudget){
          const id=keyOf(entry);
          if(unifiedBudget.possibleRevision||unifiedBudget.detailRequests>=unifiedBudget.maxDetails||
            unifiedBudget.attempted.has(id)||entry.linkedNotice)return;
          unifiedBudget.attempted.add(id);
          unifiedBudget.detailRequests++;
          try {
            doc=await (api.readTrialBody?api.readTrialBody(board,entry,bodyReader,signal):
              api.read(board,entry.id,bodyReader,signal,entry));
          } catch (error) {
            signal.throwIfAborted();
            if(error instanceof NativeNoticeReadError){
              const counts=unifiedBudget.nativeFailures??={};
              counts[error.stage]=(counts[error.stage]??0)+1;
            }
            return;
          }
          if(doc.entry.id!==entry.id||doc.entry.boardId!==entry.boardId||doc.entry.title!==entry.title||
             doc.entry.posted!==entry.posted||doc.entry.modified!==entry.modified||
             doc.bundle.title!==entry.title||doc.bundle.url!==entryUrl(entry))return;
          // A public body-only adapter may omit a duplicate posting stamp
          // from its passages. Only this exact verified original's entry
          // can provide it, never a fetch time, cache stamp or title year.
          const postedAt=doc.entry.posted;
          if(!Number.isFinite(campusPostingTime(postedAt)))return;
          const original=doc.bundle.url;
          doc={...doc,bundle:{...doc.bundle,passages:doc.bundle.passages.flatMap(p=>{
            if(p.kind!=="official"||p.extraction||p.fileName||p.page||p.locator||
              p.url!==original||p.title!==doc!.entry.title||p.publisherUrl&&p.publisherUrl!==original||
              p.postedAt&&campusPostingTime(p.postedAt)!==campusPostingTime(postedAt))return [];
            return [{...p,postedAt,publisherUrl:original}];
          })}};
          if(doc.bodyRead&&doc.bundle.passages.length)unifiedBudget.opened.add(id);
        } else {
          doc=await readOne(catalog,board,entry.id,signal,entry,matches.get(keyOf(entry)),run,options?.methodOnly,
            ranked.length===1&&!entry.linkedNotice?options?.acceptsBody:undefined);
        }
          if (!doc || (narrowed && !narrowed(doc.entry))) return;
          if(namedArchive&&keyOf(entry)===prioritised&&(!doc.bodyRead||
            !sameIndexedOriginalBody(entry,doc.entry,doc.bundle,entryUrl(entry),namedArchive)))return;
          if(!guard.validBundle(doc.bundle)||!validTitle(doc.bundle.title)){
            // A positive opposite half-year in the body is a scope mismatch.
            // An unread post or one without a clear period remains unresolved.
            if(guard.half && doc.bodyRead && doc.entry.title===entry.title){
              const header=doc.bundle.passages.filter(p=>p.kind==="official"&&!p.extraction&&!p.fileName&&p.url===doc.bundle.url)
                .map(p=>p.text).join(" ").slice(0,180);
              if(!header.includes(guard.half)&&header.includes(guard.half==="상반기"?"하반기":"상반기"))
                outsideScope.add(keyOf(entry));
            }
            // Record positive evidence of a different cohort separately
            // from pages that were unavailable or only available as images.
            if(guard.cohort && doc.bodyRead && doc.entry.title===entry.title &&
              guard.otherCohort(doc.bundle.title,doc.bundle.passages
                .filter(p=>p.kind==="official"&&!p.extraction&&!p.fileName&&p.url===doc.bundle.url)
                .map(p=>p.text).join(" ")))outsideScope.add(keyOf(entry));
            return;
          }
        const semanticHit = semanticIds.has(keyOf(entry)) && doc.entry.title === entry.title;
        const subject = supplementary.get(keyOf(entry));
        if (doc.entry.boardId !== entry.boardId || doc.entry.id !== entry.id) return;
        if (subject && (!compact(doc.entry.title).includes(compact(subject)) ||
          (focus && !compact(doc.entry.title).includes(compact(focus))))) return;
        if (!subject && !byBody.has(keyOf(entry)) && !semanticIds.has(keyOf(entry)) &&
          doc.entry.title===entry.title && doc.entry.posted===entry.posted) return doc;
        // A text-index match or image caption may have vanished. Recheck the
        // actual document and scope before counting the slot as filled.
        const passages = doc.bundle.passages;
        const hit = passages.some(p => p.kind === "official" && !p.extraction && relevant(normalized(p.text))) ||
          relevant(imageKeys(passages));
        if (!acceptsEntry(doc.entry, hit, semanticHit)) return undefined;
        if (rank(doc.entry, terms, years, semester, semanticHit || hit || Boolean(subject) || matches.has(keyOf(entry)) || profile.confident(doc.entry)) < 0) return undefined;
        return doc;
      });
      documents.push(...results);
      readable += results.filter(doc=>doc?.bundle.passages.length).length;
      const examined=documents.flatMap(d=>d?[d.bundle]:[]);
      if(probing){
        if(readable===precise && !moreEvidence(examined))break;
        probing=false;
        wanted=4;
      }
      if (recent || (readable < wanted && documents.length < ranked.length)) continue;
      if (expanded || !moreEvidence(examined)) break;
      const gaps = gapsFor(intent,examined);
      const canExpand = run && !unifiedBudget && !options?.keyword && !periodOrder && !options?.listCandidates && !options?.exclude?.size;
      const alias = canExpand && documents.length >= ranked.length && ranked.length < 12
        ? alternateTopic(query,keyword,ranked.map(r=>r.entry.title),gaps) : undefined;
      if (documents.length >= ranked.length && !alias) break;
      if (run && !run.reserve("공지",gaps)) break;
      expanded=true;
      if (alias) {
        const seen = new Set(ranked.map(r=>keyOf(r.entry)));
        const permittedGroups=queriedGroups.filter(g=>alias.term!==alternative || !retried.has(g)).slice(0,2)
          .filter(()=>reserveSupplemental());
        const responses=await parallel(permittedGroups,2,async group=>{
            try { return (await lookup(group,alias.term)).filter(e=>inGroup(e,group)); }
          catch { signal.throwIfAborted(); return []; }
        });
        for(const entry of responses.flat().sort(newest)) {
          const k=keyOf(entry);
            if(!validTitle(entry.title) || (narrowed && !narrowed(entry)) || ranked.length>=12 || seen.has(k) || !selected.has(entry.boardId) ||
            !compact(entry.title).includes(compact(alias.subject)) ||
            (focus && !compact(entry.title).includes(compact(focus))) ||
            options?.exclude?.has(entryUrl(entry)) || !acceptsEntry(entry)) continue;
          const score=rank(entry,terms,years,semester,true);
          if(score<0) continue;
          seen.add(k);
          supplementary.set(k,alias.subject);
          ranked.push({entry,score,titleMatch:1});
        }
      }
      // Keep the ordering of revision audits. For ordinary questions the next
      // batch targets unfilled fields, using index hints only for ordering.
      if (!options?.listCandidates && gaps.length) {
        const priority = (e:NsuEntry) => gapScore(e.title+" "+(corpus.get(keyOf(e))??""),gaps);
        const spare=ranked.splice(documents.length);
        ranked.push(...spare.sort((a,b)=>priority(b.entry)-priority(a.entry)));
      }
      wanted = Math.min(8,readable+4);
    }
    // Keep the unread newer titles for the correction/extension resolver.
    const more = ranked.length > documents.length;
    ranked.length = documents.length;
    if (ranked.some(({entry})=>beforeRead.get(keyOf(entry))!==catalog.details[keyOf(entry)])) await save(catalog);
    const bundles = documents.flatMap(doc => doc?.bundle.passages.length ? [doc.bundle] : []);
    if(trace)trace.acceptedBodies+=bundles.length;
    if(!recent&&!options?.listCandidates&&!periodOrder){
      // Only order within an already accepted scope. These scores are
      // discovery cues, not permission to assert a fact or cross documents.
      const quality=new Map(bundles.map(b=>[b,profile.coverage(b)]));
      bundles.sort((a,b)=>{
        const identity=profile.titleWeight(b.title)-profile.titleWeight(a.title);
        const detail=(quality.get(b)??0)-(quality.get(a)??0);
        return Math.abs(identity)>=6?identity:detail||identity;
      });
    }
    const recentPosts = recent || options?.listCandidates ? ranked.map(({ entry }, index) => {
      const document = documents[index];
      const url = document?.bundle.url ?? entryUrl(entry);
      return { title: document?.bundle.title ?? entry.title, url, posted: document?.entry.posted || entry.posted,
        bodyRead: Boolean(document?.bodyRead) || hasBodyOcr(document), bundle: document?.bundle };
    }).filter((_,i)=>!outsideScope.has(keyOf(ranked[i].entry))).sort((a, b) => b.posted.localeCompare(a.posted)) : undefined;
    const lost = ranked.length - bundles.length;
    const errors = remote.filter(rows => rows === null).length;
    const notes = [
      storedGroups.size ? "최근 확인한 학교 목록과 저장된 공식 본문을 사용했어요." : "",
      expanded ? "첫 후보에 필요한 항목이 없어 다른 공지를 더 찾아봤어요." : "",
      bundles.length ? "남서울대 공개 게시판에서 관련 원문 " + bundles.length + "건을 읽었어요." : "남서울대 공개 게시판에서 이 질문에 쓸 원문을 확보하지 못했어요.",
      lost ? "후보 " + lost + "건은 본문과 첨부를 확인하지 못했어요." : "",
      errors ? "일부 학교 게시판의 실시간 검색 응답을 받지 못했어요." : "",
    ];
    if(storedGroups.size&&bundles.length){
      const reused=new Set(indexed.filter(([id,e])=>!matches.has(id)&&
        [...storedGroups].some(group=>inGroup(e,group))).map(([,e])=>entryUrl(e)));
      bundles.forEach((b,i)=>{if(reused.has(b.url))bundles[i]={...b,notices:[...new Set([...b.notices,notes[0]])]};});
    }
    return { bundles, more, note: notes.filter(Boolean).join(" "), recentPosts };
  }

  async function latest(query: string, signal: AbortSignal) {
    const { boards, recent } = noticeScope(query);
    if (!recent || !boards.length) return undefined;
    const answer = await search(query, signal);
    return { ...answer, scope: boards.map(board => board.name).join(" · ") };
  }

  // Saved evidence projection: no refresh, direct read, network, model or
  // persistence. It is not consulted by answer or application routing.
  async function coverage(input:CoverageInput){
    const stored=await load();
    return measureCampusCoverage({
      listings:stored.listings,details:stored.details,registeredBoard:id=>boardById.has(id),
      canonical:entry=>boardById.has(entry.boardId)&&!entry.linkedNotice?entryUrl(entry):undefined,
    },input);
  }
  // Unused by application routing. Offline experiment on an explicitly
  // supplied, exact canonical archive URL; never searches the network or
  // converts a keyword-index row into quoteable evidence.
  async function storedHistoricalOriginal(url:string, question:string, asOf:string, signal:AbortSignal){
    signal.throwIfAborted();
    if(question.length>270||!/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(asOf)||
      /https?:|@|학번|비밀번호|내\s*(?:계정|성적|신청)|개인\s*정보/.test(question))return;
    const now=Date.parse(asOf);
    if(!Number.isFinite(now)||!historicalQuestion(question,now)||revisionTitle.test(question))return;
    let found:ReturnType<typeof noticeLocation>;
    try{found=noticeLocation(url);}catch{return;}
    if(!found||boardUrl(found.board,found.id)!==url)return;
    const scope=noticeScope(question,question), guard=noticeScopeGuard(question);
    if(scope.recent||!guard.year||!scope.boards.some(b=>b.id===found.board.id))return;
    const stored=await load();
    signal.throwIfAborted();
    const lists=scope.boards.flatMap(b=>stored.listings.filter(l=>l.boardId===b.id));
    if(lists.length!==scope.boards.length||new Set(lists.map(l=>l.boardId)).size!==lists.length||
      !lists.every(l=>completeStoredNoticeListing(l,now,cachedListingFor)&&l.entries.every(e=>e.boardId===l.boardId)))return;
    const ids=lists.flatMap(l=>l.entries);
    if(ids.some(e=>revisionTitle.test(e.title)&&guard.validTitle(e.title)))return; // no safe unchanged claim
    const listed=ids.find(e=>e.boardId===found.board.id&&e.id===found.id);
    if(!listed||!guard.validTitle(listed.title))return;
    const body=verifiedStoredNoticeBody({asOf:now,window:freshFor,canonical:url,listed,detail:stored.details[keyOf(listed)],
      titleOk:guard.validTitle,bundleOk:guard.validBundle});
    signal.throwIfAborted();
    return body;
  }
  return { refresh, refreshHtmlBodyHints, savedLinks, savedNotices, direct, search, latest, coverage, storedHistoricalOriginal, status: async () => summary(await load()) };
}

export type CampusCatalog = ReturnType<typeof createCampusCatalog>;
