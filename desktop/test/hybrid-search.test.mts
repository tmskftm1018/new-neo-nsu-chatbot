import { planQuestion, missingAspects } from "../src/question-plan.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCampusCatalog } from "../src/campus-catalog.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import { researchContext, checkRef, officialBody } from "../src/documents.ts";
import { investigation, alternateTopic } from "../src/investigation.ts";
import { uniqueChunks, rerankChunks } from "../src/context-chunks.ts";
import { createVectorSearch, titleMatches } from "../src/semantic-search.ts";
import { pack, unpack, cosine } from "../src/vector-format.ts";
const signal = new AbortController().signal;
const run = () => investigation({ stage: "", boards: 0, pages: 0, webCalls: 0, modelCalls: 0, elapsed: 0 });
const url = "https://www.nsu.ac.kr/";
const row = { title: "안내", id: "p", text: "", url, kind: "official" as const };

test("표의 열 이름은 검색에만 쓰고 다른 셀을 이어붙인 인용은 허용하지 않음", async () => {
  const b = officialBody(
    "<table><tr><th>구분</th><th>참가비</th></tr><tr><td>재학생</td><td>무료</td></tr><tr><td>졸업생</td><td>5천원</td></tr></table>",
    "수업",
    url,
  );
  const c = await researchContext([b], [], "참가비", 10, "");
  const p = c.data.passages.find((r) => r.text === "재학생 무료")!;
  assert.equal(p.tableHeader, "구분 | 참가비");
  assert.equal(c.data.passages.length, 2);
  const cite = (quote: string) => checkRef({ passageId: p.id, quote, translation: "" }, c.passages);
  assert.ok(cite("재학생 무료"));
  assert.equal(cite("참가비 무료"), undefined);
  assert.equal(cite("재학생 5천원"), undefined);
});
test("분할 경계의 금지 조건, 쪽수, 중복, OCR 보존 및 원본 비전송", async () => {
  const text = "가".repeat(494) + " 신청 가능" + " 불가 사항입니다.".repeat(36);
  const parent = { ...row, page: 3, locator: "2항", text };
  const chunks = uniqueChunks([parent, parent, { ...parent, page: 4 }]);
  assert.ok(
    chunks.length >= 4 && chunks.every((c) => c.text.length <= 540 && text.includes(c.text) && c.locator === "2항"),
  );
  assert.equal(chunks.filter((p) => p.page === 4).length, chunks.length / 2);
  const b = { title: "안내", url, links: [], notices: [], passages: [parent] };
  const ctx = await researchContext([b], [], "신청 가능", 10, "");
  const p = ctx.data.passages.find((p) => p.text.endsWith("신청 가능"))!;
  assert.ok(p);
  assert.equal(checkRef({ passageId: p.id, quote: "신청 가능", translation: "" }, ctx.passages), undefined);
  assert.ok(!JSON.stringify(ctx.data).includes(text));
  assert.equal(uniqueChunks([{ ...parent, extraction: "ocr" }]).length, 1);
});
test("의미 점수로 후순위 구절 복구, OCR·다른 학기는 임베딩에서 제외", async () => {
  const rows = ["행사 혜택", "학사 안내", "교내 주거시설", "다른 학기", "스캔"].map((text, i) => ({
    ...row,
    text,
    title: i === 3 ? "2025학년도 1학기" : "안내",
    extraction: i === 4 ? "ocr" : undefined,
  }));
  const ranked = await rerankChunks(rows, "2026학년도 2학기 숙소", "", async (_q, values) => {
    assert.equal(values.length, 3);
    return new Map(values.map((text) => [text, text.includes("주거") ? 0.91 : 0.72]));
  });
  assert.equal(ranked[0].text, "교내 주거시설");
  assert.equal(
    (await titleMatches(async (_q, ts) => new Map(ts.map((t) => [t, 0.9])), "비용", ["A", "B"])).size,
    0,
  );
});
test("로컬 모델 실패 시 기존 검색 지속, 취소 시 즉시 전파, 벡터 압축 복원", async () => {
  const v = Float32Array.from({ length: 384 }, (_, i) => Math.sin(i));
  const unit = v.map((x) => x / Math.hypot(...v));
  assert.ok(cosine(unit, unpack(pack(unit))!) > 0.999);
  assert.equal(unpack("AAA"), undefined);
  let attempts = 0;
  const create = createVectorSearch("missing-test-index", async () => {
    attempts++;
    throw Error("timeout");
  });
  const search = create(signal);
  for (let i = 0; i < 2; i++) assert.equal((await search("전공", ["전과"], "titles")).size, 0);
  assert.equal(attempts, 1);
  await assert.rejects(create(AbortSignal.abort())("질문", ["메뉴"], "titles"), { name: "AbortError" });
});
test("질문 벡터는 요청 단위, 자료 벡터는 재사용하며 새 자료는 총 64개로 제한", async () => {
  let queries = 0,
    docs = 0;
  const create = createVectorSearch("missing-test-index", async (values, q) => {
    if (q) queries++;
    else docs += values.length;
    return values.map(() => new Float32Array([1]));
  });
  const search = create(signal);
  for (let i = 0; i < 5; i++)
    await search(
      "질문",
      Array.from({ length: 30 }, (_, j) => String(i * 100 + j)),
      "chunks",
    );
  assert.equal(docs, 64);
  assert.equal(queries, 1);
  await create(signal)("질문", ["0"], "chunks");
  assert.equal(docs, 64);
  assert.equal(queries, 2);
});
function mockCatalog(count: number, complete = false) {
  const reads: number[] = [],
    queries: string[] = [];
  const catalog = createCampusCatalog(undefined, sampleDependencies().reader, {
    async list(_b, _p, _s, keyword) {
      queries.push(keyword ?? "");
      const extra = keyword?.includes("금액");
      const entries = (extra ? [1, 9, 10, 11, 12] : Array.from({ length: count }, (_, i) => i + 1)).map((id) => ({
        id,
        boardId: 2,
        pinned: false,
        posted: "2026-11-" + (30 - id),
        modified: "2026-11-29",
        title:
          (id === 10 ? "2025" : "2026") +
          "학년도 " +
          (id === 11 ? "1" : "2") +
          "학기 " +
          (id === 12 ? "별개행사" : "푸른별") +
          " " +
          (id === 9 ? "참가비" : "신청 일정"),
      }));
      return { entries, total: entries.length, rejected: 0 };
    },
    async read(_b, id, _r, _s, entry) {
      reads.push(id);
      return {
        entry: entry!,
        bundle: officialBody(
          "<p>신청 기간 11월 22일 " + (complete || id === 9 ? "참가비 5000원" : "") + "</p>",
          entry!.title,
          url + id,
        ),
        attachments: 0,
        attachmentsRead: 0,
        imagesRead: 0,
        bodyRead: true,
        retryAttachments: false,
      };
    },
  });
  const investigation = run();
  const search = () =>
    catalog.search("2026학년도 2학기 푸른별 신청 기간과 비용", signal, undefined, {
      boardIds: [2],
      run: investigation,
    });
  return { reads, queries, search, stats: investigation.stats };
}
test("첫 4건에 금액이 없으면 9번째 참가비 자료 우선, 충분하면 추가 조사 생략", async () => {
  for (const complete of [false, true]) {
    const { search, reads, stats, queries } = mockCatalog(9, complete);
    await search();
    assert.equal(reads.length, complete ? 4 : 8);
    if (!complete) assert.equal(reads[4], 9);
    assert.equal(queries.length, 1);
    assert.deepEqual(stats.extraSearches ?? [], complete ? [] : ["공지 · 금액"]);
  }
});
test("후보 소진 시 공개된 주제와 누락 항목만 재검색, 타 학기·주제·중복 차단", async () => {
  const { search, reads, stats, queries } = mockCatalog(1);
  await search();
  assert.deepEqual(queries, ["푸른별", "푸른별 금액"]);
  assert.deepEqual(reads, [1, 9]);
  assert.deepEqual(stats.extraSearches, ["공지 · 금액"]);
  assert.equal(alternateTopic("홍길동 202612345", "홍길동", ["푸른별"], ["금액"]), undefined);
});
test("학교 안내와 게시판이 추가 조사 한도 공유", () => {
  const r = run();
  assert.ok(r.reserve("학교 안내", ["신청 기간"]));
  assert.ok(!r.reserve("학교 안내", ["신청 기간"]));
  assert.ok(r.reserve("공지", ["연락처"]));
  assert.ok(r.reserve("공지", ["금액"]));
  assert.ok(!r.reserve("공지", ["제출 서류"]));
});
test("이용 기간과 연장 방법을 신청 일정과 구분하고 복합 질문은 두 기간을 모두 유지", () => {
  const question = "도서관 책 대출 기간이랑 연장 방법 알려줘";
  assert.deepEqual(planQuestion(question).fields, ["이용 기간", "연장 방법"]);
  assert.deepEqual(missingAspects(question, [{ ...row, text: "도서 대출 기간은 14일입니다." }]), ["연장 방법"]);
  assert.deepEqual(planQuestion("대여 신청 기간과 이용 기간").fields, ["신청 기간", "이용 기간"]);
});
