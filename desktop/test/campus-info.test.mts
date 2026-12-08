import assert from "node:assert/strict";
import { test } from "node:test";
import { isNoticeRequest, privateGradeAnswer, runCampusInfo } from "../src/campus-info.ts";
import { admissionTypesIn, admissionsGuideOutline, createCampusInfoSources, officialCampusUrl } from "../src/campus-info-sources.ts";
import { officialBody } from "../src/documents.ts";
import type { Reader } from "../src/documents.ts";
import { sampleCampusInfo } from "../src/fixtures.ts";
import { createCampusCoverage } from "../src/campus-coverage.ts";
import { admissionDateRange } from "../src/admission-schedule.ts";
import { readableCampusHistory } from "../src/campus-info-history.ts";

const reader: Reader = { async read() { return null; }, async localPdf() { return []; }, async image() { return undefined; } };
const signal = () => new AbortController().signal;
const question = (text: string) => ({ kind: "text" as const, seen: "unknown" as const, text });

test("plain information and admissions questions have a dedicated path while deadline and verification still use the notice harness", () => {
  assert.equal(isNoticeRequest(question("졸업논문 알려줘")), false);
  assert.equal(isNoticeRequest(question("남서울대 졸업요건 중 사회봉사 시간은 신입생과 편입생 각각 몇 시간 이상이야?")), false);
  assert.equal(isNoticeRequest(question("남서울대 인공지능소프트웨어학과 공개 교과과정에서 전공필수를 알려줘")), false);
  assert.equal(isNoticeRequest(question("정시 원서접수 마감이 언제야?")), false);
  assert.equal(isNoticeRequest(question("복학 일정 알려줘")), true);
  assert.equal(isNoticeRequest(question("학사공지에 있는 학칙을 알려줘")), true);
  assert.equal(isNoticeRequest(question("국가근로 연장 공지 원문 보여줘")), true);
  assert.equal(isNoticeRequest(question("신청은 몇 시까지야?")), true);
  assert.equal(isNoticeRequest({ ...question("정시 모집요강"), verify: true }), true);
  assert.equal(isNoticeRequest({ ...question("오늘까지"), kind: "kakao" }), true);
});

test("individual grade queries return the official viewing guide without keeping the original question", () => {
  const report = privateGradeAnswer(question("내 남서울대 2026학년도 2학기 성적표에서 전공 평점이 몇 점인지 확인해줘."));
  assert.match(report?.notes[0] ?? "", /개인 평점은 이 앱에서 확인할 수 없어요/);
  assert.equal(report?.question, "개인 성적 조회");
  assert.equal(report?.sections.length, 0);
  assert.match(report?.sources[0]?.url ?? "", /menu_id=141/);
  assert.equal(privateGradeAnswer(question("남서울대 23학번의 조기졸업 평점평균 요건은 몇 점이야?")), undefined);
  assert.equal(privateGradeAnswer(question("내 졸업에 교양 학점은 몇 학점 필요해?")), undefined);
});

test("school and department menu bodies are read with the department alias matched and the canonical official link kept", async () => {
  const menu = (id: number, title: string) => ({ id, title, content: { type_code: 5 } });
  const menuHtml = (row: unknown) => "<script>var MENU_LIST = " + JSON.stringify({ list: [row] }) + ";</script>";
  const discovered = createCampusInfoSources(reader, {
    async html(url) {
      return { url, html: menuHtml(url.includes("cs.nsu.ac.kr") ? menu(667, "교과과정") : menu(141, "성적평가 및 졸업논문")) };
    },
    async menu(_host, id) {
      const title = id === 141 ? "성적평가 및 졸업논문" : "교과과정";
      const html = id === 141 ? "<p>학과에 따라 졸업시험 등으로 대체할 수 있습니다.</p>" : "<p>전공필수 과목에는 파이썬프로그래밍이 있습니다.</p>";
      return { id, title, is_available: 1, is_deleted: 0, is_restrictable: 0, content: { type_code: 5, data: { html } } };
    },
  });
  const school = await discovered.search("졸업논문 알려줘", signal());
  assert.ok(school.bundles[0].passages[0].text.includes("졸업시험"));
  const department = await discovered.search("컴소과 어떤 과목을 배워?", signal());
  assert.deepEqual(department.departments, ["인공지능소프트웨어학과"]);
  assert.match(department.bundles[0].url, /cs\.nsu\.ac\.kr\/\?m1=page%25&menu_id=667%25/);
  assert.ok(department.bundles[0].passages[0].text.includes("파이썬프로그래밍"));
});

test("an admissions page's official PDF link and displayed outline are available without executing page scripts", () => {
  const index = JSON.stringify(JSON.stringify({ data: [[8, "전형일정"], [20, "선발 기준"], [null, null]] }));
  const url = "https://www.namseoul.net/submenu.do?menuurl=test";
  const result = admissionsGuideOutline(
    '<div class="content"><h3 class="el_lv1Heading">정시 모집요강</h3><a href="/file/download.do?ofn=guide.pdf">PDF</a></div>' +
      '<script>var dataJson = JSON.parse(' + index + ');</script>', url,
  );
  assert.ok(result?.passages[0].text.includes("전형일정 8쪽"));
  assert.match(result?.links[0].url ?? "", /namseoul\.net\/file\/download\.do/);
  assert.equal(officialCampusUrl("https://nsu.ac.kr.example.org"), false);
});

test("words spanning 접수 시작 do not add 수시 to a regular-admission question", async () => {
  const text = "남서울대 2027학년도 정시 인터넷 원서접수 시작일과 마감 날짜·시각을 알려줘.";
  assert.deepEqual(admissionTypesIn(text), ["정시"]);
  assert.deepEqual(admissionTypesIn("수시평가 결과는 수시로 조회하나요"), []);
  assert.deepEqual(admissionTypesIn("수시와 정시 모집요강 비교"), ["수시", "정시"]);
  const early = "https://www.namseoul.net/submenu.do?menuurl=early";
  const regular = "https://www.namseoul.net/submenu.do?menuurl=regular";
  const checked: string[] = [];
  const guides = createCampusInfoSources({
    ...reader, async read(url) {
      return officialBody("<p>전형별 공식 안내입니다.</p>", "모집요강", url);
    },
  }, {
    async html(url) {
      checked.push(url);
      return { url, html: url.endsWith("/main.do")
        ? `<ul class="mnb_lg"><li><a>수시</a><ul class="mnb_md"><li><a href="${early}">모집요강</a></li></ul></li>
            <li><a>정시</a><ul class="mnb_md"><li><a href="${regular}">모집요강</a></li></ul></li></ul>`
        : "" };
    },
    async menu() { return null; },
  });
  assert.deepEqual((await guides.search(text, signal())).bundles.map(bundle => bundle.url), [regular]);
  assert.equal(checked.includes(early), false);
});

test("library searches follow the official 이용안내 menu to the published lending rules", async () => {
  const library = "https://nsulib.nsu.ac.kr";
  const home = library + "/";
  const guide = library + "/local/html/service_info1";
  const lending = library + "/local/html/service_info2";
  const checked: string[] = [];
  const guides = createCampusInfoSources({
    ...reader, async read(url) {
      return url === lending ? officialBody("<p>도서 대출규정 · 학부생 7책 15일</p>", "대출규정", url) : null;
    },
  }, {
    async html(url) {
      checked.push(url);
      return { url, html: url === home ? '<a href="/local/html/service_info1">이용안내</a>' :
        url === guide ? '<a href="/local/html/service_info2">대출규정</a>' : "" };
    },
    async menu() { return null; },
  });
  const result = await guides.search("남서울대 도서관에서 학부생은 책을 몇 권까지 빌릴 수 있고 대출 기간은 며칠이야?", signal());
  assert.ok(checked.includes(guide));
  assert.equal(result.bundles[0].url, lending);
  assert.match(result.bundles[0].passages[0].text, /학부생 7책 15일/);
});

test("general answers omit unsupported numbers and hold unreadable thesis lists while showing their official link", async () => {
  const campusUrl = "https://cs.nsu.ac.kr/?m1=page%25&menu_id=4470%25";
  const bundle = officialBody("<p>논문 자료는 2026학년도 학과 자료실에서 공개합니다.</p>", "학과 논문 자료", campusUrl);
  const result = await runCampusInfo({
    async search() { return { bundles: [bundle], departments: [], missed: 0 }; },
  }, {
    async ask(_prompt, schema) {
      return schema.parse({
        title: "자료 확인", format: "list", sections: [
          { heading: "공개 자료", text: "2026학년도 학과 자료실에 공개합니다.", refs: [{ passageId: "p1", quote: bundle.passages[0].text }] },
          { heading: "마감", text: "2027년에 마감합니다.", refs: [{ passageId: "p1", quote: bundle.passages[0].text }] },
          { heading: "링크", text: "공식 게시판에서 접수합니다.", refs: [{ passageId: "p1", quote: "공식 게시판에서 접수합니다." }] },
        ],
      });
    },
  }, "학과 자료실 공개 정보", signal());
  assert.deepEqual(result.sections.map(row => row.heading), ["공개 자료"]);
  const external = "https://drive.google.com/file/d/sample/preview";
  bundle.links.push({ id: "", kind: "page", url: external, label: "학과가 공개한 졸업논문 자료", publisherUrl: campusUrl });
  const list = await runCampusInfo({
    async search() { return { bundles: [bundle], departments: ["컴퓨터소프트웨어학과"], missed: 0 }; },
  }, {
    async ask() { assert.fail("A heading and unreadable attachment cannot ground a list of theses"); },
  }, "컴소과 졸업논문 제목 목록", signal());
  assert.deepEqual(list.sections, []);
  assert.ok(list.sources.some(source => source.url === external));
});

test("questions about a specific term use the matching official notice instead of the general or previous-term guide", async () => {
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=100708";
  const text = "도서대출이 있는 경우 휴학 신청 불가. 지도교수의 상담내용이 입력되어야 휴학 신청 가능.";
  const active = officialBody(`<p>${text}</p>`, "2026-2학기 휴학 신청 안내", url);
  const prior = officialBody("<p>이전 학기 기준입니다.</p>", "2026-1학기 휴학 신청 안내", url.replace("100708", "1"));
  const result = await runCampusInfo({ async search() { assert.fail("The scoped question should start with official notices."); } },
    { async ask(prompt, schema) {
      const context = JSON.parse(prompt.split("\n자료 ").at(-1)!);
      assert.equal(context.academicTerm, "2026학년도 2학기");
      assert.deepEqual(context.passages.map((passage: { url: string }) => passage.url), [url]);
      return schema.parse({ title: "휴학 신청 전 확인", format: "overview", sections: [
        { heading: "도서 반납과 지도교수 상담", text, refs: [{ passageId: "p1", quote: text }] },
      ] });
    } }, "2026학년도 2학기 휴학 신청 안내 기준을 알려줘.", signal(), "2026-12-07T06:00:00+09:00",
    { async search(query) { assert.equal(query, "휴학 2026학년도 2학기"); return { bundles: [prior, active] }; } });
  assert.equal(result.sections[0].evidence[0].url, url);
  assert.equal(result.scopeLabel, "2026학년도 2학기");
});

test("a scoped question can show the exact notice clauses when model citations cannot be verified", async () => {
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=100708";
  const notice = officialBody("<p>※ 지도교수의 상담내용이 입력되어야 신청가능함 ※ 도서대출이 있는 경우 휴학 신청 불가</p>",
    "2026-2학기 휴학 신청 안내", url);
  const result = await runCampusInfo({ async search() { assert.fail("The targeted notice is available."); } },
    { async ask(_prompt, schema) { return schema.parse({ title: "요약", format: "overview", sections: [] }); } },
    "2026학년도 2학기 휴학에서 도서관에서 빌린 책과 지도교수 상담 조건은?", signal(), "2026-12-07T06:00:00+09:00",
    { async search() { return { bundles: [notice] }; } });
  assert.equal(result.sections[0].heading, "공식 공지의 관련 문구");
  assert.deepEqual(result.sections[0].evidence.map(proof => proof.quote), [
    "지도교수의 상담내용이 입력되어야 신청가능함", "도서대출이 있는 경우 휴학 신청 불가",
  ]);
  assert.ok(result.sections[0].evidence.every(proof => proof.url === url));
});

test("the sample uses a cited explanation and a department follow-up without contacting a provider", async () => {
  const result = await sampleCampusInfo(signal());
  assert.equal(result.format, "overview");
  assert.ok(result.sections[0].text.includes("졸업시험"));
  assert.match(result.followUp ?? "", /학과/);
});

test("menu coverage distinguishes known pages, deferred dynamic lists, failed bodies and partial documents", async () => {
  const site = "https://cs.nsu.ac.kr/";
  const make = (menu: number, dynamic = false) => ({ title: "메뉴 " + menu, url: site + "?menu_id=" + menu, group: "학사", dynamic });
  const [read, partial, failed, dynamic, pending] = [make(1), make(2), make(3), make(4, true), make(5)];
  const coverage = createCampusCoverage([{ url: site, name: "학과" }]);
  coverage.listed(site, [read, partial, failed, dynamic, pending, read]);
  coverage.checked(read, officialBody("<p>읽을 수 있는 공식 안내입니다.</p>", read.title, read.url));
  const document = officialBody("<p>첨부 문서의 안내 페이지입니다.</p>", partial.title, partial.url);
  document.notices.push("첨부 원문 미확인");
  coverage.checked(partial, document);
  coverage.checked(failed, null);
  assert.deepEqual((await coverage.status())[0].menus.map(menu => menu.state), ["read", "partial", "failed", "dynamic", "pending"]);
  assert.deepEqual(coverage.nextBatch().map(target => target.url), [pending.url]);
  coverage.listed(site, []);
  assert.equal((await coverage.status())[0].menus.length, 5);
  assert.match((await coverage.status())[0].note ?? "", /메뉴 목록/);
});

test("body reading reaches unchecked sites before repeating already sampled sites", () => {
  const sites = Array.from({ length: 14 }, (_, index) => ({
    name: "학과 " + index, url: "https://department" + index + ".nsu.ac.kr/",
  }));
  const coverage = createCampusCoverage(sites);
  for (const site of sites) {
    coverage.listed(site.url, Array.from({ length: 15 }, (_, index) => ({
      title: "교과과정 " + index, group: "교육", url: site.url + "?menu_id=" + index,
    })));
  }
  const first = coverage.nextBatch();
  assert.equal(new Set(first.map(target => new URL(target.url).hostname)).size, 12);
  for (const target of first) coverage.checked(target, officialBody("<p>공식 교과과정 본문</p>", target.title, target.url));
  assert.deepEqual(coverage.nextBatch().slice(0, 2).map(target => new URL(target.url).origin + "/"), sites.slice(12).map(site => site.url));
});

test("an unreadable admissions table yields a page link instead of an OCR excerpt", async () => {
  const page = "https://www.namseoul.net/submenu.do?menuurl=test";
  const file = "https://www.namseoul.net/file/pdfDown.pdf?sfn=quote.pdf";
  const bundle = officialBody("<p>정시 모집요강 · 전형일정 8쪽</p>", "정시 모집요강", page);
  bundle.passages[0].board = "입학처 모집요강 목차";
  bundle.admissionPdfUrl = file;
  bundle.passages.push({ id: "", title: bundle.title, url: file, publisherUrl: page, page: 8, externalPdf: true,
    kind: "official", extraction: "ocr", text: "전형일정 원서접수 2026년 12월 29일 18:00" });
  const result = await runCampusInfo({
    async search() { return { bundles: [bundle], departments: [], missed: 0 }; },
  }, { async ask() { assert.fail("Raw OCR cannot ground an admissions answer"); } },
  "정시 추가서류 제출 마감 시각", signal());
  assert.deepEqual(result.sections, []);
  assert.deepEqual(result.guidePages, [{ title: "전형일정", url: file, page: 8, pdf: true }]);
  assert.ok(result.notes.some(note => note.includes("확정하지 못했어요")));
  assert.ok(!JSON.stringify(result).includes("18:00"));
});

test("an older saved answer hides its OCR dump and keeps the official guide pages", () => {
  const url = "https://www.namseoul.net/submenu.do?menuurl=regular";
  const file = "https://www.namseoul.net/file/pdfDown.pdf?sfn=regular.pdf";
  const result = readableCampusHistory({
    title: "2027학년도 정시 모집요강", checkedAt: "2026-12-07T00:00:00Z", kind: "campus-info",
    question: "정시 모집요강 알려줘", format: "list", notes: [], sources: [{ label: "공식 모집요강", url }],
    sections: [
      { heading: "PDF 4쪽 자동 인식", text: "깨진 AEEEEE", evidence: [{
        title: "2027학년도 정시 모집요강", kind: "official", url: file, publisherUrl: url, page: 4,
        externalPdf: true, extraction: "ocr", quote: "깨진 AEEEEE",
      }] },
      { heading: "전형일정", text: "모집요강 목차에 표시된 위치는 8쪽입니다.", evidence: [
        { title: "2027학년도 정시 모집요강", kind: "official", url, quote: "전형일정 8쪽" },
      ] },
    ],
  });
  assert.deepEqual(result.sections, []);
  assert.deepEqual(result.guidePages, [{ title: "전형일정", url: file, page: 8, pdf: true }]);
  assert.ok(!JSON.stringify(result).includes("AEEEEE"));
});

test("date ranges use the recorded months and reject impossible or ambiguous dates", () => {
  assert.deepEqual(admissionDateRange("2028. 2. 27.(일) ~ 29.(화)"), { start: "2028-02-27", end: "2028-02-29" });
  assert.deepEqual(admissionDateRange("2026년 12월 30일부터 2027년 1월 2일까지".replace("부터", "~")), { start: "2026-12-30", end: "2027-01-02" });
  assert.equal(admissionDateRange("2027. 2. 27. ~ 30."), undefined);
  assert.equal(admissionDateRange("2027. 1. 4. ~ 7. / 2027. 1. 8. ~ 12."), undefined);
});

test("an online application question gives dates only from the verified row or opens the original page when unresolved", async () => {
  const url = "https://www.namseoul.net/submenu.do?menuurl=sample";
  const file = "https://www.namseoul.net/file/pdfDown.pdf?sfn=sample.pdf";
  const bundle = officialBody("<p>정시 모집요강 · 전형일정 11쪽</p>", "2028학년도 정시 모집요강", url);
  bundle.passages[0].board = "입학처 모집요강 목차";
  bundle.admissionPdfUrl = file;
  bundle.passages.push({ id: "", kind: "official", url: file, publisherUrl: url, page: 11, externalPdf: true, extraction: "ocr",
    title: bundle.title, text: "추가서류 제출 2028년 1월 12일 17:00" });
  const text = "남서울대 2028학년도 정시 인터넷 원서접수 시작일과 마감 시각 알려줘";
  const campus = { async search() { return { bundles: [bundle], departments: [], missed: 0 }; } };
  const withoutLlm = { async ask(): Promise<never> { assert.fail("An uncertain table should never become a model guess."); } };
  const unresolved = await runCampusInfo(campus, withoutLlm, text, signal());
  assert.ok(unresolved.notes.some(note => note.includes("확정하지 못했어요")));
  assert.equal(unresolved.guidePages?.[0].page, 11);
  assert.ok(!JSON.stringify(unresolved).includes("17:00"));
  bundle.passages.push({ ...bundle.passages[1], text: "원서접수 · 인터넷 · 2028. 1. 4. ~ 6. · 18:00까지",
    admissionOnlineDates: { start: "2028-01-04", end: "2028-01-06", clock: "18:00" } });
  const resolved = await runCampusInfo(campus, withoutLlm, text, signal());
  assert.deepEqual(resolved.sections.map(section => section.text), ["2028년 1월 4일", "2028년 1월 6일 18:00"]);
  assert.equal(resolved.sections[1].evidence[0].url, file);
  assert.equal(resolved.sections[1].evidence[0].extraction, "ocr");
  const overview = await runCampusInfo(campus, withoutLlm, "정시 모집요강 알려줘", signal());
  assert.equal(overview.title, bundle.title);
  assert.deepEqual(overview.sections.map(section => section.text), ["2028년 1월 4일", "2028년 1월 6일 18:00"]);
  assert.equal(overview.guidePages?.[0].page, 11);
  assert.ok(!JSON.stringify(overview).includes("17:00"));
});

test("the early-graduation GPA rule picks only the applicable admission cohort", async () => {
  const source = officialBody("<p>총 평점평균이 4.0(2008~2022학번), 4.2(2023학번 이후) 이상인 자</p>",
    "졸업 및 수료", "https://www.nsu.ac.kr/?m1=page%25&menu_id=139%25");
  const guides = { async search() { return { bundles: [source], departments: [], missed: 0 }; } };
  const withoutLlm = { async ask(): Promise<never> { assert.fail("The GPA cohorts should be evaluated from the official text."); } };
  const earlier = await runCampusInfo(guides, withoutLlm, "22학번 조기졸업 평점은?", signal());
  assert.deepEqual(earlier.sections.map(section => section.text), ["조기졸업 평점평균 요건은 4.0 이상입니다."]);
  const later = await runCampusInfo(guides, withoutLlm, "2023년에 입학했는데 조기졸업 평점 기준은?", signal());
  assert.deepEqual(later.sections.map(section => section.text), ["조기졸업 평점평균 요건은 4.2 이상입니다."]);
  const generic = await runCampusInfo(guides, withoutLlm, "조기졸업 평점 기준은?", signal());
  assert.equal(generic.sections.length, 2);
  assert.match(generic.followUp ?? "", /몇 년도에 입학/);
});

test("an explicitly requested admissions year does not use a newer year's guide as its evidence", async () => {
  const later = officialBody("<p>2027학년도 정시모집 안내 본문입니다.</p>",
    "2027학년도 정시 모집요강", "https://www.namseoul.net/submenu.do?menuurl=example");
  const result = await runCampusInfo({ async search() { return { bundles: [later], departments: [], missed: 0 }; } },
    { async ask() { assert.fail("The published guide belongs to a different application year."); } }, "2026학년도 정시 모집요강", signal());
  assert.deepEqual(result.sections, []);
  assert.ok(result.notes.some(note => note.includes("모집연도")));
});
