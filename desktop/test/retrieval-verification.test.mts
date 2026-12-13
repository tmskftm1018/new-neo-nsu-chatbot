import { createCampusInfoSources } from "../src/campus-info-sources.ts";
import { privateCampusRecordAnswer } from "../src/campus-info.ts";
import { groundedText, verifiedCondition } from "../src/evidence-checks.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCampusInfo, isNoticeRequest } from "../src/campus-info.ts";
import { runNotice } from "../src/agent.ts";
import { scores } from "../src/contracts.ts";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { officialBody, selectContext } from "../src/documents.ts";
import { academicNoticeRequest, seasonalNoticeRequest, sameSeasonalNoticeTitle } from "../src/academic-notices.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import type { Providers } from "../src/providers.ts";

const at = "2026-12-12T05:00:00Z";
const signal = new AbortController().signal;
const { reader } = sampleDependencies();
const bundle = (text: string, index = 0) =>
  officialBody("<p>" + text + "</p>", "공식 자료", "https://www.nsu.ac.kr/fixture/" + index);
const ref = (quote: string) => ({ passageId: "p1", quote });
const input = (text: string) => ({ kind: "text" as const, text, seen: "unknown" as const });
function mock(...answers: unknown[]): Providers {
  return {
    async ask(_, schema) {
      return schema.parse(answers.shift());
    },
    async search() {
      assert.fail("No paid search");
    },
  };
}

async function info(quote: string, text: string, heading = "안내", question = "학사 안내", source = quote) {
  return runCampusInfo(
    {
      async search() {
        return { bundles: [bundle(source)], missed: 0, departments: [] };
      },
    },
    mock({ title: "안내", format: "overview", sections: [{ heading, text, refs: [ref(quote)] }] }),
    question,
    signal,
    at,
  );
}
test("reject swapped values, reversed eligibility and mismatched units without losing valid summaries", async () => {
  const hours = "하계는 15시, 동계는 16시까지 운영합니다.";
  for (const [source, answer] of [
    [hours, "하계는 16시, 동계는 15시까지 운영합니다."],
    ["휴학생은 신청할 수 없습니다.", "휴학생도 신청할 수 있습니다."],
    ["재학생은 신청 가능합니다.", "재학생은 신청할 수 없습니다."],
    ["신청 기준은 3학점 이상입니다.", "신청 기준은 3학점 이하입니다."],
    ["대출 한도는 5권입니다.", "대출 기한은 5일입니다."],
    ["평일 09:30, 주말 10:00", "평일 09:00, 주말 10:30"],
    ["기본 12학점, 추가 3학점", "기본 3학점, 추가 12학점"],
  ]) {
    assert.equal((await info(source, answer)).sections.length, 0, answer);
  }
  assert.equal((await info(hours, "16시", "여름방학")).sections.length, 0);
  assert.equal((await info(hours, "15시", "여름방학")).sections.length, 1);
  assert.equal((await info("재학생만 신청할 수 있습니다.", "재학생만 신청할 수 있습니다.")).sections.length, 1);
  assert.equal(
    (await info("휴학생 신청 가능", "휴학생 신청 가능", "대상", "지원 대상", "휴학생 신청 가능하지 않습니다.")).sections
      .length,
    0,
  );
});

async function notice(quote: string, reason: string, question: string, label: string, conditions: unknown[] = []) {
  return runNotice(
    reader,
    mock(
      { title: "모집 안내", query: "모집", items: [{ id: "a", label, claim: question }] },
      { items: [{ id: "a", status: "supported", reason, refs: [ref(quote)] }], conditions },
    ),
    { ...input(question), verify: true },
    signal,
    at,
    {
      async direct() {
        return undefined;
      },
      async search() {
        return { bundles: [bundle(quote)] };
      },
    },
    false,
  );
}
test("a valid reference cannot certify an invented grade or narrow a range", async () => {
  for (const [quote, value] of [
    ["신청 대상은 재학 중인 3학년으로 한정합니다.", 2],
    ["신청 대상은 2학년 이상입니다.", 2],
    ["2학년 및 3학년 학생을 선발합니다.", 2],
    ["신청 대상에서 2학년은 제외합니다.", 2],
  ] as const) {
    const result = await notice(quote, "2학년 지원 가능", "2학년 지원 가능", "지원 자격", [
      { kind: "year", value, ref: ref(quote) },
    ]);
    assert.deepEqual(result.conditions, []);
    if (quote.includes("한정") || quote.includes("제외")) assert.equal(result.items[0].status, "unknown");
  }
});
test("search terms survive notice cache eviction but cannot override changed listing metadata", async () => {
  let version = 1;
  const entries = Array.from({ length: 38 }, (_, index) => ({
    id: index + 1,
    boardId: 2,
    pinned: false,
    number: index + 1,
    title: "상담 운영 " + (index + 1) + "회",
    posted: "2026-09-01",
    modified: "2026-09-01",
  }));
  const catalog = createCampusCatalog(undefined, reader, {
    async list(boards, page, _signal, keyword) {
      if (boards[0]?.id !== 2 || keyword) return { entries: [], total: 0, rejected: 0 };
      return {
        entries: entries.map((e) => ({ ...e, modified: e.id === 1 && version === 2 ? "2026-11-01" : e.modified })),
        total: entries.length,
        rejected: 0,
      };
    },
    async read(_board, id, _reader, _signal, entry) {
      return {
        entry: entry!,
        bundle: bundle(id === 1 ? "편의장비 대여 서비스" : "다른 본문", id),
        bodyRead: true,
        attachments: 0,
        attachmentsRead: 0,
        imagesRead: 0,
        retryAttachments: false,
      };
    },
  });
  await catalog.refresh(signal, { readBodies: false });
  for (let i = 1; i <= 38; i += 4)
    await catalog.search("상담", signal, "상담", { boardIds: [2], accepts: (e) => e.id >= i && e.id < i + 4 });
  const find = () => catalog.search("편의장비를 알려줘", signal, "편의장비", { boardIds: [2] });
  assert.equal((await find()).bundles.length, 1);
  version++;
  await catalog.refresh(signal, { readBodies: false });
  assert.equal((await find()).bundles.length, 0);
});
test("explicit score requests count each named measure and require a matched value", async () => {
  const q = "언어 성적 기준은 ABC와 XYZ 각각 어떻게 돼?";
  const missing = await notice("ABC, XYZ 등 증명서 제출", "ABC와 XYZ 증명서가 필요해요.", q, "공인어학성적 기준");
  assert.equal(missing.items.length, 2);
  assert.deepEqual(scores(missing.items), { matched: null, coverage: 0 });
  const good = await notice("ABC 30점, XYZ 50점 이상", "ABC 30점, XYZ 50점 이상", q, "성적 기준");
  assert.equal(scores(good.items).coverage, 100);
  const partial = await notice("ABC 30점, XYZ 50점 이상", "ABC 30점", q, "성적 기준");
  assert.equal(scores(partial.items).coverage, 50);
});
test("candidate search refills failed slots and keeps unread revisions in the audit list", async () => {
  const calls: number[] = [];
  const catalog = createCampusCatalog(undefined, reader, {
    async list() {
      return {
        total: 5,
        rejected: 0,
        entries: Array.from({ length: 5 }, (_, i) => ({
          id: i + 1,
          boardId: 2,
          pinned: false,
          posted: "2026-11-0" + (5 - i),
          modified: "2026-11-01",
          title: "특강 모집" + (i ? "" : " 정정"),
        })),
      };
    },
    async read(_board, id, _reader, _abort, entry) {
      calls.push(id);
      if (id < 5) throw Error("unavailable");
      return {
        entry: entry!,
        bundle: bundle("특강 장소 안내", id),
        bodyRead: true,
        attachments: 0,
        attachmentsRead: 0,
        imagesRead: 0,
        retryAttachments: false,
      };
    },
  });
  const result = await catalog.search("특강", signal, "특강", { boardIds: [2], listCandidates: true });
  assert.equal(result.bundles.length, 1);
  assert.equal(result.recentPosts?.[0].bodyRead, false);
  assert.equal(calls.length, 5);
});
test("global passage ranking recovers a late exact hit even with Korean particles", () => {
  const sources = Array.from({ length: 9 }, (_, i) => {
    const b = bundle(i === 8 ? "가상특강 신청장소" : "소개 문구", i);
    b.passages.push({ ...b.passages[0], text: "기타" });
    return b;
  });
  const selected = selectContext(sources, [], "가상특강의 신청장소는?", 15, "").data.passages;
  assert.match(selected[0].text, /신청장소/);
  assert.ok(selected.length <= 15);
});
test("Korean calendar years override default semester, and campus-only excludes exchange", () => {
  for (const [phrase, year] of [
    ["작년", "2025"],
    ["올해", "2026"],
    ["내년", "2027"],
  ]) {
    assert.equal(academicNoticeRequest(phrase + " 1학기 복학 언제야?", at)?.year, year);
  }
  assert.equal(academicNoticeRequest("올해 1학기 복학 언제야?", "2026-12-31T15:00:00Z")?.year, "2027");
  assert.equal(academicNoticeRequest("복학 언제야?", at)?.year, "2027");
  const s = seasonalNoticeRequest("2026 하계 계절학기 교내 개설과목")!;
  assert.equal(sameSeasonalNoticeTitle("2026 하계 계절학기 타 대학 학점교류 안내", s), false);
  assert.equal(isNoticeRequest(input("지원센터는 여름방학에 몇 시에 문을 닫아?")), false);
});

test("a second local batch can supply a missing result without external search", async () => {
  const doc1 = bundle("언어 시험 ABC 증명서 제출", 1);
  const doc2 = bundle("ABC 400점 이상", 2);
  const q = "어학 성적 ABC 점수 기준은?";
  let calls = 0,
    reads = 0;
  const result = await runNotice(
    reader,
    {
      async ask(prompt, schema) {
        calls++;
        if (calls === 1)
          return schema.parse({ title: "모집", query: "모집", items: [{ id: "1", label: "점수 기준", claim: q }] });
        const passages = JSON.parse(prompt.split("\n자료 ").at(-1)!).passages;
        const hit = passages.find((p: { text: string }) => p.text.includes("400"));
        return schema.parse({
          items: [
            {
              id: "1",
              status: "supported",
              reason: hit ? "ABC 400점 이상" : "ABC 증명서 제출",
              refs: [{ passageId: hit?.id ?? "p1", quote: hit?.text ?? doc1.passages[0].text }],
            },
          ],
        });
      },
      async search() {
        assert.fail("should use the school catalog first");
      },
    },
    input(q),
    signal,
    at,
    {
      async direct() {
        return undefined;
      },
      async search(query, _signal, _scope, options) {
        reads++;
        if (reads === 1) return { bundles: [doc1], more: true };
        assert.ok(options?.exclude?.has(doc1.url));
        return { bundles: [doc2] };
      },
    },
  );
  assert.equal(calls, 3);
  assert.equal(reads, 2);
  assert.equal(result.items[0].evidence[0].url, doc2.url);
  assert.equal(result.items[0].status, "supported");
});

test("service discovery follows an institution's official guide and ignores third party links", async () => {
  const root = "https://service.nsu.ac.kr/";
  const page = root + "usage";
  const discovery = createCampusInfoSources(
    {
      ...reader,
      async read(url, title) {
        assert.equal(url, page);
        return officialBody("<p>평일 09:00~15:00</p>", title, url);
      },
    },
    {
      async html(url) {
        if (url === root) return { url, html: '<nav><a href="/usage">이용안내</a><a href="/login">로그인</a></nav>' };
        assert.equal(new URL(url).hostname, "www.nsu.ac.kr");
        return {
          url,
          html: '<script>var MENU_LIST = {"list":[{"id":7,"title":"가상지원센터","content":{"type_code":5}}]};</script>',
        };
      },
      async menu(host, id) {
        return {
          id,
          title: "가상지원센터",
          is_available: 1,
          is_restrictable: 0,
          is_deleted: 0,
          content: {
            type_code: 5,
            data: { html: '<a href="https://thirdparty.example">홈페이지</a><a href="' + root + '">홈페이지</a>' },
          },
        };
      },
    },
  );
  const result = await discovery.search("가상지원센터 몇 시까지 운영해?", signal);
  assert.equal(result.bundles[0].url, page);
});
test("a term remembered from a guide body finds the correct menu and refreshes the source", async () => {
  let version = 1;
  const discovery = createCampusInfoSources(reader, {
    async html(url) {
      return {
        url,
        html: '<script>var MENU_LIST = {"list":[{"id":8,"title":"행정실","content":{"type_code":5}}]};</script>',
      };
    },
    async menu(host, id) {
      return {
        id,
        title: "행정실",
        is_available: 1,
        is_restrictable: 0,
        is_deleted: 0,
        content: { type_code: 5, data: { html: "<p>물품보관함 대여 기간 " + version + "일</p>" } },
      };
    },
  });
  await discovery.search("행정실", signal);
  version++;
  const result = await discovery.search("물품보관함", signal);
  assert.match(result.bundles[0].passages[0].text, /2일/);
});
test("grade particles and unrelated claims, private lookups, ranges and reversed decisions", async () => {
  const e = (quote: string) => ({ title: "안내", kind: "official" as const, quote });
  assert.ok(
    groundedText("신청 대상", "1학년 재학생도 전과를 신청할 수 있습니다.", [e("본교 재학생(제한 없음, 1학년도 전과 가능)")]),
  );
  assert.ok(!groundedText("장소", "기숙사에서 선발합니다.", [e("도서관에서 반납합니다.")]));
  assert.ok(!groundedText("대상", "휴학생은 신청 가능", [e("휴학생은 신청 불가, 재학생은 신청 가능")]));
  assert.ok(!verifiedCondition({ kind: "enrolled", value: true, evidence: e("신청 대상은 재학생 또는 휴학생입니다.") }));
  assert.ok(!verifiedCondition({ kind: "year", value: 3, evidence: e("우대 대상은 3학년입니다.") }));
  assert.ok(privateCampusRecordAnswer(input("내성적 조회해줘")));
  assert.ok(privateCampusRecordAnswer(input("상담센터 예약 내역 확인해줘")));
});
test("equivalent named score requests and swapped criteria are checked even without a notice plan", async () => {
  const source = "JLPT N3 이상, JPT 430점 이상";
  const q = "JLPT와 JPT 어학 성적 기준은?";
  assert.equal((await info(source, source, "성적 기준", q)).sections.length, 1);
  assert.equal((await info(source, "JLPT 430점 이상, JPT N3 이상", "성적 기준", q)).sections.length, 0);
  const missing = await info(source, "JLPT N3 이상", "성적 기준", q);
  assert.ok(missing.notes.some((n) => n.includes("JPT") && !n.includes("JLPT")));
});
test("previously unseen Korean labels stay paired with their own values", async () => {
  for (const [left, right] of [
    ["달빛관", "별빛관"],
    ["북문", "정문"],
    ["워터볼", "창작모임"],
  ]) {
    const source = left + " 30명, " + right + " 50명";
    assert.equal((await info(source, left + "은 50명, " + right + "은 30명")).sections.length, 0);
    assert.equal((await info(source, left + "은 30명, " + right + "은 50명")).sections.length, 1);
  }
  assert.equal((await info("상담일은 3월 4일, 등록일은 5월 6일", "3월 6일입니다.")).sections.length, 0);
});
test("short dotted, hyphenated and long academic term titles outrank term-mismatched repeats", () => {
  const docs = [
    ["2021.2학기 교환과정 안내", "교환과정 신청 교환과정 신청 교환과정 신청"],
    ["2026학년도 2학기 수강신청 안내", "2026학년도 수강신청"],
    ["2026-2학기 교환과정 신청", "선발은 중앙에서 진행합니다."],
  ].map(([title, body], i) => officialBody("<p>" + body + "</p>", title, "https://www.nsu.ac.kr/test/" + i));
  for (const semester of ["2026학년도 2학기", "2026.2학기", "2026-2학기"]) {
    const first = selectContext(docs, [], semester + " 교환과정 신청", 1, "").data.passages[0];
    assert.equal(first.url, docs[2].url);
  }
});
