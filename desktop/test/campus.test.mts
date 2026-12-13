import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { campusSourceTier } from "../src/campus-source-policy.ts";
import { pdfAttachmentResult } from "../src/notice-attachment-result.ts";
import { createCampusCatalog, scanBoard } from "../src/campus-catalog.ts";
import type { CampusCatalog } from "../src/campus-catalog.ts";
import { readLatestScopedNotices } from "../src/campus-info.ts";
import { htmlBoards, htmlBoardUrl, htmlNoticeLocation, parseHtmlBoardPage, readHtmlNotice } from "../src/campus-html-boards.ts";
import { readExplicitExtendedDeadline, readExplicitSchoolSchedule, runNotice } from "../src/agent.ts";
import { academicNoticeBundles, academicNoticeRequest } from "../src/academic-notices.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import { officialBody } from "../src/documents.ts";
import { boardUrl, noticeLocation, nsuBoards, parseNsuList } from "../src/nsu-source.ts";
import type { NsuEntry } from "../src/nsu-source.ts";
import { readWorkStudyApplication } from "../src/work-study-application.ts";

const board = nsuBoards[0];
const signal = new AbortController().signal;
const baseEntry = { boardId: board.id, title: "수강신청", posted: "", modified: "" };
const pinned: NsuEntry = { ...baseEntry, id: 999, pinned: true };
const row = (number: number): NsuEntry => ({ ...baseEntry, id: number, pinned: false, number });
const winter = "2026-12-07T06:00:00+09:00";

test("undated return questions target the next semester in Korea and explicit terms take precedence", () => {
  assert.equal(academicNoticeRequest("복학 언제야?", winter)?.label, "2027학년도 1학기");
  assert.equal(academicNoticeRequest("이번 학기 복학", winter)?.label, "2026학년도 2학기");
  assert.equal(academicNoticeRequest("지난 학기 복학", winter)?.label, "2026학년도 1학기");
  assert.equal(academicNoticeRequest("2026학년도 2학기 복학 일정", winter)?.label, "2026학년도 2학기");
  assert.equal(academicNoticeRequest("2026년 복학 일정", winter)?.query, "복학 2026학년도");
  assert.equal(academicNoticeRequest("1학기 휴학 신청 언제야?", winter)?.label, "2027학년도 1학기");
  assert.equal(academicNoticeRequest("2학기 복학 일정", winter)?.label, "2026학년도 2학기");
  assert.equal(academicNoticeRequest("복학 언제야?", "2027-02-28T14:59:59Z")?.label, "2027학년도 1학기");
  assert.equal(academicNoticeRequest("복학 언제야?", "2027-02-28T15:00:00Z")?.label, "2027학년도 2학기");
  assert.equal(academicNoticeRequest("지금 휴학 가능한가요?", winter)?.label, "2026학년도 2학기");
});

test("undated academic notice searches use the most recent announced term and filter out other topics", () => {
  const request = academicNoticeRequest("최신 휴학 신청 공지 알려줘", winter)!;
  const make = (title: string, id: number, published: string) => {
    const bundle = officialBody("<p>신청 기간 안내입니다.</p>", title,
      "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=" + id);
    bundle.passages[0].postedAt = published;
    return bundle;
  };
  const prior = make("2026-2학기 휴학 신청 안내", 1, "2026-05-21 10:00:00");
  const next = make("2027-1학기 휴학 신청 안내", 2, "2026-11-23 10:00:00");
  const futurePost = make("2027-2학기 휴학 신청 안내", 3, "2027-05-01 10:00:00");
  const unrelated = make("2027학년도 2학기 전과 신청 안내 (휴학 및 복학)", 4, "2026-11-27 10:00:00");
  assert.deepEqual(academicNoticeBundles([prior, next, futurePost, unrelated], request), [next]);
});

test("the return schedule uses next-term official dates and does not reuse a previous term when the next notice is missing", async () => {
  const make = (title: string, id: number, window: string) =>
    officialBody(`<p>신청기간 : ${window}</p>`, title, "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=" + id);
  const previous = make("2026-2학기 복학신청 안내", 100706, "2026.7.1.(수) ~ 7.31.(금)");
  const next = make("2027-1학기 복학신청 안내", 106368, "2027.1.4.(월 ) ~ 1.29.( 금 )");
  const input = { kind: "text" as const, seen: "unknown" as const, text: "복학 언제야?" };
  const answer = await readExplicitSchoolSchedule({ async search(query) {
    assert.equal(query, "복학 2027학년도 1학기");
    return { bundles: [previous, next] };
  } }, input, signal, winter);
  assert.match(answer?.schedule?.end ?? "", /2027년 1월 29일/);
  assert.equal(answer?.schedule?.status, "접수 예정");
  assert.equal(answer?.schedule?.evidence[0].publisherUrl, next.url);
  const missing = await readExplicitSchoolSchedule({ async search() { return { bundles: [previous] }; } }, input, signal, winter);
  assert.equal(missing?.schedule?.start, undefined);
  assert.equal(missing?.schedule?.status, "공식 공지 확인 필요");
  assert.deepEqual(missing?.schedule?.evidence, []);
});

test("NSU board listing deduplicates pinned posts and detects paging gaps", async () => {
  const firstPage = [pinned, ...Array.from({ length: 100 }, (_, index) => row(102 - index))];
  const list = async (_boards: readonly typeof board[], page: number) => ({
    entries: page === 1 ? firstPage : [pinned, row(2), row(1)], total: 102, rejected: 0,
  });
  const good = await scanBoard(board, signal, list);
  assert.equal(good.entries.length, 103);
  assert.equal(good.missing, 0);
  assert.equal(good.incomplete, false);
  const changed = await scanBoard(board, signal, async (boards, page) =>
    page === 1 ? list(boards, page) : { entries: [pinned, row(3), row(1)], total: 102, rejected: 0 });
  assert.equal(changed.missing, 1);
  assert.equal(changed.incomplete, true);
});

test("NSU listings reject another board and private posts, and official body excludes markup", () => {
  const item = { id: 5, board_id: board.id, title: "학사안내", registered_date: "", last_modified_date: "", row_number: 1, is_always_on_top: 0, is_private: 0 };
  const result = parseNsuList({ total_count: 3, list: [item, { ...item, id: 6, is_private: 1 }, { ...item, id: 7, board_id: 123 }] }, new Set([board.id]));
  assert.deepEqual(result.entries.map(entry => entry.id), [5]);
  assert.equal(result.rejected, 2);
  const bundle = officialBody("<script>잘못된 내용</script><p>접수는 오후 3시까지입니다.</p>", "학사안내", "https://www.nsu.ac.kr/");
  assert.equal(bundle.passages[0].text, "접수는 오후 3시까지입니다.");
  assert.equal(officialBody("<p><br></p>", "제목만 제공", "https://www.nsu.ac.kr/").passages.length, 0);
});

test("public listing numbers remain accounted for when an entry cannot be indexed", async () => {
  const item = { id: 1, board_id: board.id, title: "공개", registered_date: "", last_modified_date: "",
    row_number: 1, is_always_on_top: 0, is_private: 0 };
  const payload = { total_count: 3, list: [
    item,
    { ...item, id: 2, row_number: 2, title: "비공개 제목", is_readable: 0 },
    { ...item, id: 3, row_number: 3, title: "   " },
  ] };
  const source = () => Promise.resolve(parseNsuList(payload, new Set([board.id])));
  const result = await scanBoard(board, signal, source);
  assert.deepEqual(result.entries.map(entry => entry.id), [1]);
  assert.equal(result.restricted, 1);
  assert.equal(result.untitled, 1);
  assert.equal(result.missing, 0);
  assert.equal(result.incomplete, false);
  assert.doesNotMatch(JSON.stringify(await source()), /비공개 제목/);
  payload.list.pop();
  const partial = await scanBoard(board, signal, source);
  assert.equal(partial.missing, 1);
  assert.equal(partial.incomplete, true);
});

test("CMS notice links preserve department paths and resolve shared boards without indexing them twice", () => {
  assert.equal(new Set(nsuBoards.map(row => row.id)).size, nsuBoards.length);
  const farm = nsuBoards.find(row => row.id === 875)!;
  const url = boardUrl(farm, 372);
  assert.equal(new URL(url).pathname, "/department/sfarm");
  assert.equal(noticeLocation(url)?.board, farm);
  assert.equal(noticeLocation(url.replace("/department/sfarm", "/"))?.board, undefined);
  const mirrored = "https://gks.nsu.ac.kr/?m1=page_board_detail&menu_id=3334&board_content_id=106862";
  assert.equal(noticeLocation(mirrored)?.board.id, 833);
  assert.equal(noticeLocation(mirrored.replace("https://", "https://user@")), undefined);
});

test("library totals include pinned positions and restricted rows without indexing their titles", async () => {
  const library = htmlBoards[1];
  const rows = '<tr class="always"><td class="alwaysNum">공지</td><td class="title">' +
    '<a href="/bbs/content/1_8?subject_code=1">공개 첫 글</a></td><td class="reportDate">2026-12-07</td></tr>' +
    '<tr><td class="num">2</td><td class="title"><a href="/bbs/guestContentPassword/1_7?subject_code=1">비공개 제목</a></td></tr>' +
    '<tr><td class="num">3</td><td class="title">관리자에 의해 삭제된 게시물입니다.&nbsp;</td></tr>';
  const prefix = '<div class="listInfo"><span class="totalcount">3</span></div><div id="divContent"><table class="mobileTable"><tbody>';
  const parse = (content: string) => parseHtmlBoardPage(library, prefix + content + "</tbody></table></div>", 1);
  const page = parse(rows);
  assert.deepEqual(page.entries.map(entry => [entry.id, entry.number]), [[8, 1]]);
  assert.equal(page.numberedPins, true);
  assert.doesNotMatch(JSON.stringify(page), /비공개 제목/);
  const listing = await scanBoard(library, signal, async () => page);
  assert.equal(listing.restricted, 1);
  assert.equal(listing.deleted, 1);
  assert.equal(listing.missing, 0);
  assert.equal(listing.incomplete, false);
  const partial = await scanBoard(library, signal, async () => parse(rows.replace('class="num">2', 'class="num">4')));
  assert.equal(partial.incomplete, true);
  assert.equal(htmlNoticeLocation(htmlBoardUrl(library, 8))?.id, 8);
  assert.equal(htmlNoticeLocation(htmlBoardUrl(library, 7).replace("/content/", "/guestContentPassword/")), undefined);
});

test("admissions rows distinguish public links and the detail reader keeps original PDF page evidence", async () => {
  const admission = htmlBoards[0];
  const detail = htmlBoardUrl(admission, 831);
  const linked = "https://nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=106167";
  const listingHtml = '<dl class="bl_brd_ctrls_total"><dd><strong>2</strong></dd></dl><div class="bl_board_body">' +
    '<div class="bl_board_unit"><div class="bl_board_no"><img src="/notice.svg"></div><a class="bl_board_subject" href="javascript:openUrl(\'' +
    linked + '\',\'1\', \'810\');">본교 장학 공지</a></div>' +
    '<div class="bl_board_unit"><div class="bl_board_no">1</div><a class="bl_board_subject" href="javascript:pop_pass_open(\'831\',\'N\');">박람회 안내</a></div></div>';
  const listing = parseHtmlBoardPage(admission, listingHtml, 1);
  assert.equal(listing.numberedPins, true);
  assert.deepEqual(listing.entries.map(entry => entry.linkedNotice), [linked, undefined]);
  const requiredFile = "https://www.namseoul.net/file/download.do?sfn=event.pdf&ofn=event.pdf";
  const fakeReader = { ...sampleDependencies().reader, async read(url: string) {
    assert.equal(url, requiredFile);
    return { url, title: "event.pdf", links: [], notices: [], pdfPageCount: 3, passages: [{ id: "", kind: "source" as const,
      title: "행사 일정", text: "토요일 오전 10시", page: 2, url }] };
  } };
  const result = await readHtmlNotice(admission, 831, fakeReader, signal, listing.entries[1], async url => {
    assert.equal(url, detail);
    return { url, html: '<div class="bl_boardView"><h2 class="bl_boardView_subject">박람회 안내</h2>' +
      '<div class="bl_boardView_infos"><dl><dd>2026-12-07</dd></dl><a href="' + requiredFile +
      '">event.pdf</a><a href="https://elsewhere.example/file.pdf">외부 파일</a></div><div class="board-view__cont">' +
      '<p>박람회 참가 안내입니다.</p></div></div><footer>다른 정보</footer>' };
  });
  assert.equal(result.attachmentsRead, 1);
  assert.equal(result.bundle.passages[1].publisherUrl, detail);
  assert.equal(result.bundle.passages[1].page, 2);
  assert.deepEqual(result.attachmentResults, [{ name: "event.pdf", state: "read", pdfPageCount: 3, pagesRead: 1 }]);
  assert.doesNotMatch(JSON.stringify(result.bundle), /다른 정보|외부 파일/);
});

test("PDF attachment audit distinguishes extraction limits, HTML responses and textless PDFs", () => {
  const file = { url: "https://www.nsu.ac.kr/doc.pdf", title: "doc.pdf", passages: [], links: [], notices: [] };
  assert.equal(pdfAttachmentResult("doc.pdf", file).state, "not-pdf");
  assert.equal(pdfAttachmentResult("doc.pdf", { ...file, pdfPageCount: 2 }).state, "no-text");
  assert.deepEqual(pdfAttachmentResult("doc.pdf", { ...file, pdfReadIssue: "limit", pdfPageCount: 46 }),
    { name: "doc.pdf", state: "limit", pdfPageCount: 46, pagesRead: 0 });
  assert.equal(pdfAttachmentResult("doc.pdf", { ...file, pdfReadIssue: "decode-failed" }).state, "unavailable");
});

test("department HTML boards account for old-style pinned positions and recognize newer empty lists", async () => {
  const gnu = htmlBoards.find(row => row.id === -4)!;
  const current = htmlBoards.find(row => row.id === -5)!;
  const gnuRows = '<section id="bo_list"><div id="bo_list_total"><span>Total 2건</span></div><table><tbody>' +
    '<tr class="bo_notice"><td class="td_num2">공지</td><td class="td_subject"><div class="bo_tit"><a href="?bo_table=sub6_1&amp;wr_id=91">고정 공지</a></div></td></tr>' +
    '<tr><td class="td_num2">1</td><td class="td_subject"><div class="bo_tit"><a href="?bo_table=sub6_1&amp;wr_id=92">일반 공지</a>' +
    '<i class="fa fa-lock"></i></div></td><td class="td_datetime">12-07</td></tr></tbody></table></section>';
  const old = await scanBoard(gnu, signal, async () => parseHtmlBoardPage(gnu, gnuRows, 1));
  assert.equal(old.total, 2);
  assert.equal(old.missing, 0);
  assert.equal(old.restricted, 1);
  assert.equal(old.entries[0].number, 2);

  const modern = parseHtmlBoardPage(current, '<table class="board-table"><tbody class="b-regular-list">' +
    '<tr><td class="b-num-box">1</td><td class="b-td-left"><div class="b-title-box">' +
    '<a href="?mode=view&amp;articleNo=55" data-article-no="55">학과 공지</a>' +
    '<div class="b-m-con"><span>관리자</span><span>26.12.07</span><span>100</span></div></div></td></tr></tbody></table>', 1);
  assert.equal(modern.entries[0].posted, "2026-12-07");
  assert.equal(modern.total, 1);
  assert.equal(htmlNoticeLocation(htmlBoardUrl(current, 55))?.id, 55);
  assert.equal(campusSourceTier(htmlBoardUrl(current, 55)), "institutional");
  assert.equal(campusSourceTier("https://aim.nsu.ac.kr/aim/community/unregistered.do"), "excluded");
  const empty = parseHtmlBoardPage(current, '<table class="board-table"><tbody><tr><td class="b-no-post">등록된 글이 없습니다.</td></tr></tbody></table>', 1);
  assert.equal(empty.total, 0);
  assert.equal(empty.rejected, 0);
});

test("department notice searches stay on the named board and list recent notices by publication", async t => {
  const directory = await mkdtemp(join(tmpdir(), "contextlens-campus-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const nursing = nsuBoards.find(row => row.host === "nursing.nsu.ac.kr")!;
  const latest = { ...row(2), boardId: nursing.id, title: "실습 안내", posted: "2026-12-01", modified: "2026-12-01" };
  const older = { ...row(1), boardId: nursing.id, title: "실습 변경", posted: "2026-09-01", modified: "2026-12-04", pinned: true };
  const imageOnly = { ...row(3), boardId: nursing.id, title: "공식 게시판 이미지", posted: "2026-12-02", modified: "2026-12-02" };
  const keywords: (string | undefined)[] = [];
  const catalog = createCampusCatalog(directory, sampleDependencies().reader, {
    async list(boards, page, _signal, keyword) {
      assert.deepEqual(boards, [nursing]);
      assert.equal(page, 1);
      keywords.push(keyword);
      const entries = keyword ? [older, latest] : [older, latest, imageOnly];
      return { entries, total: entries.length, rejected: 0 };
    },
    async read(board, id) {
      assert.equal(board, nursing);
      if (id === imageOnly.id) throw new Error("The body could not be read");
      const entry = id === latest.id ? latest : older;
      return { entry, bundle: officialBody("<p>간호학과 실습 안내입니다.</p>", entry.title, boardUrl(board, id)),
        bodyRead: true, attachments: 0, attachmentsRead: 0, retryAttachments: false, imagesRead: 0 };
    },
  });
  const input = { kind: "text" as const, seen: "unknown" as const, text: "간호학과 최신 공지사항 알려줘" };
  const recent = await readLatestScopedNotices(catalog, input, signal);
  assert.equal(recent?.scopeLabel, "간호학과");
  assert.deepEqual(recent?.sections.map(section => section.heading), ["공식 게시판 이미지", "실습 안내", "실습 변경"]);
  assert.match(recent?.sections[0].text ?? "", /본문 미확인/);
  assert.equal(recent?.sections[0].evidence.length, 0);
  assert.deepEqual(recent?.sources.map(source => source.url), [boardUrl(nursing, 3), boardUrl(nursing, 2), boardUrl(nursing, 1)]);
  assert.equal(await readLatestScopedNotices(catalog, { ...input, verify: true }, signal), undefined);
  const topic = await catalog.search("실습 공지", signal, "간호학과 실습 공지 알려줘");
  assert.deepEqual(topic.bundles.map(bundle => bundle.title), [latest.title, older.title]);
  assert.deepEqual(keywords, [undefined, "실습"]);
});

test("notice investigation uses a verified campus document before a paid web search", async () => {
  const { reader, providers } = sampleDependencies();
  const candidate = await reader.read("https://campus.contextlens.example/notice", "교내 학습지원 장학금", signal);
  assert.ok(candidate);
  const outcome = await runNotice(reader, { ...providers, async search() { throw new Error("Unexpected search"); } }, {
    kind: "text", text: "교내 학습지원 장학금은 2학년도 신청할 수 있나요?", seen: "unknown",
  }, signal, "2026-12-04T00:00:00+09:00", {
    async direct() { return undefined; },
    async search() { return { bundles: [candidate] }; },
  });
  assert.equal(outcome.items[0].status, "contradicted");
  assert.equal(outcome.items[0].evidence[0].page, 3);
});

test("an image-only extension gives a deadline without running a model when the title corroborates the image", async () => {
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=106167";
  const title = "2026 겨울방학 국가근로 희망자 신청 안내(기간연장 ~12.4.(금))";
  const text = "04 신청기간 2026.11.16.(월) ~ 12.4.(금) 23시까지 기한엄수";
  const passage = { id: "", url: "https://www.nsu.ac.kr/api/file/get?path=html_editor/sample.png", publisherUrl: url,
    kind: "official" as const, extraction: "ocr" as const, title, text, ocrDeadlineLines: [text] };
  const bundle = { title, url, passages: [passage], links: [], notices: [] };
  const post = { title, url, posted: "2026-11-12", bodyRead: false, bundle };
  const entry = { ...row(1), title, posted: post.posted, boardId: 3 };
  const catalog: Pick<CampusCatalog, "search"> = { async search(query, _signal, _scope, options) {
    assert.equal(query, "국가근로 2026 겨울방학 연장");
    assert.deepEqual(options?.boardIds, [3]);
    assert.equal(options?.accepts?.(entry), true);
    assert.equal(options?.accepts?.({ ...entry, title: title.replace("희망자", "희망근로지") }), false);
    return { bundles: [bundle], recentPosts: [post] };
  } };
  const input = { kind: "text" as const, seen: "unknown" as const, text: "남서울대 2026년 겨울방학 국가근로 연장 공지의 최종 신청 마감 날짜와 시각은?" };
  const result = await readExplicitExtendedDeadline(catalog, input, signal, winter);
  assert.equal(result?.items[0].status, "supported");
  assert.match(result?.items[0].reason ?? "", /2026년 12월 4일 23:00/);
  assert.equal(result?.items[0].evidence[0].publisherUrl, url);
  assert.equal(await readExplicitExtendedDeadline(catalog, { ...input, text: input.text + " 신청 방법도 알려줘." }, signal, winter), undefined);
  assert.equal(await readExplicitExtendedDeadline(catalog, { ...input, text: input.text.replace("국가근로", "국가근로 희망근로지") }, signal, winter), undefined);
  passage.ocrDeadlineLines = [];
  const partial = await readExplicitExtendedDeadline(catalog, input, signal, winter);
  assert.deepEqual(partial?.items.map(item => [item.label, item.status]), [["마감일", "supported"], ["마감 시각", "unknown"]]);
  assert.match(partial?.items[0].reason ?? "", /공식 공지 제목에서 확인한 마감일은 2026년 12월 4일/);
  assert.equal(partial?.items[0].evidence[0].url, url);
  assert.doesNotMatch(JSON.stringify(partial), /23:00|23시/);
  passage.text = text.replace("12.4.", "12.5.");
  passage.ocrDeadlineLines = [passage.text];
  const disagreement = await readExplicitExtendedDeadline(catalog, input, signal, winter);
  assert.equal(disagreement?.items[0].status, "unknown");
  assert.doesNotMatch(JSON.stringify(disagreement), /2026년 12월 (?:4|5)일|23:00/);
  const changed = { ...post, title: title.replace("기간연장 ~12.4.(금)", "기간정정"), posted: "2026-12-05", bundle: undefined,
    url: url.replace("106167", "106168") };
  const newer = await readExplicitExtendedDeadline({ async search() { return { bundles: [bundle], recentPosts: [post, changed] }; } },
    input, signal, winter);
  assert.equal(newer?.items[0].status, "unknown");
  assert.equal(newer?.items[0].evidence[0].url, changed.url);
});

test("a school board outage can reuse recently read evidence from the same scoped search", async () => {
  const academic = nsuBoards.find(board => board.menu === 187)!;
  const entry = { ...row(9), id: 106368, boardId: academic.id, title: "2027-1학기 복학신청 안내", posted: "2026-11-20" };
  const url = boardUrl(academic, entry.id);
  let listStatus: "live" | "down" | "empty" = "live";
  let reads = 0;
  const catalog = createCampusCatalog(undefined, sampleDependencies().reader, {
    async list() {
      if (listStatus === "down") throw Error("Temporary failure");
      return { entries: listStatus === "live" ? [entry] : [], total: listStatus === "live" ? 1 : 0, rejected: 0 };
    },
    async read() {
      reads++;
      return { entry, bundle: officialBody("<p>신청기간 2027년 1월 4일 ~ 2027년 1월 29일</p>", entry.title, url),
        bodyRead: true, attachments: 0, attachmentsRead: 0, imagesRead: 0, retryAttachments: false };
    },
  });
  const query = "2027학년도 1학기 복학";
  const options = { boardIds: [academic.id], keyword: "복학" };
  assert.deepEqual((await catalog.search(query, signal, query, options)).bundles.map(bundle => bundle.url), [url]);
  listStatus = "down";
  assert.deepEqual((await catalog.search(query, signal, query, options)).bundles.map(bundle => bundle.url), [url]);
  listStatus = "empty";
  assert.deepEqual((await catalog.search(query, signal, query, options)).bundles, []);
  assert.equal(reads, 1);
});

test("a joined work-study question broadens the official search and confirms the student application row", async t => {
  const directory = await mkdtemp(join(tmpdir(), "contextlens-work-study-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const scholarship = nsuBoards.find(board => board.id === 3)!;
  const first = { ...row(81), boardId: scholarship.id, title: "2027-1학기 국가근로장학금 1차신청", posted: "2026-11-20" };
  const closed = { ...first, id: 80, title: "2026-2학기 국가근로장학금 3차 신청", posted: "2026-10-01" };
  const unrelated = { ...first, id: 82, title: "2026 겨울방학 국가근로 희망근로지 신청", posted: "2026-12-06" };
  const dates = "신청기간 2026. 11. 24.(화) 09:00 ~ 학생 신청 . 2027.1. 7.(2) 18:00";
  const documents = "서류 제출 및 2026. 11. 24.(화) 09:00 ~ 가구원 동의 2027. 1. 14.(목) 18:00";
  const searched: string[] = [];
  const read: number[] = [];
  let useConfirmedDates = true;
  const catalog = createCampusCatalog(directory, sampleDependencies().reader, {
    async list(boards, _page, _signal, keyword) {
      assert.deepEqual(boards, [scholarship]);
      searched.push(keyword!);
      const entries = keyword === "국가근로장학금" ? [unrelated, closed] : [first, closed];
      return { entries, total: entries.length, rejected: 0 };
    },
    async read(board, id) {
      read.push(id);
      const entry = id === first.id ? first : closed;
      const url = boardUrl(board, id);
      const bundle = officialBody("", entry.title, url);
      if (id === first.id) bundle.passages.push({
        id: "", title: entry.title, text: dates + " " + documents, kind: "official",
        extraction: "ocr", publisherUrl: url, url: "https://www.nsu.ac.kr/api/file/get?path=html_editor/sample.png",
        ocrDeadlineLines: useConfirmedDates ? [dates, documents] : [documents],
      });
      return { entry, bundle, bodyRead: false, attachments: 0, attachmentsRead: 0, retryAttachments: false, imagesRead: id === first.id ? 1 : 0 };
    },
  });
  const input = { kind: "text" as const, text: "국가근로장학금신청", seen: "unknown" as const };
  const result = await readWorkStudyApplication(catalog, input, signal, winter);
  assert.deepEqual(searched, ["국가근로장학금", "국가근로"]);
  assert.deepEqual(read, [closed.id, first.id]);
  assert.equal(result?.title, first.title);
  assert.equal(result?.schedule?.start, "2026년 11월 24일 09:00");
  assert.equal(result?.schedule?.end, "2027년 1월 7일 18:00");
  assert.equal(result?.schedule?.status, "접수 기간");
  assert.equal(result?.schedule?.evidence[0].publisherUrl, boardUrl(scholarship, first.id));

  useConfirmedDates = false;
  first.modified = "2026-12-07";
  const unconfirmed = await readWorkStudyApplication(catalog, input, signal, winter);
  assert.equal(unconfirmed?.schedule?.status, "신청 기간 확인 필요");
  assert.equal(unconfirmed?.schedule?.end, undefined);
  assert.equal(unconfirmed?.schedule?.evidence[0].url, boardUrl(scholarship, first.id));
});
