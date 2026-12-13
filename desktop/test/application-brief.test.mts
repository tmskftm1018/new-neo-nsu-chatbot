import { test } from "node:test";
import assert from "node:assert/strict";
import { readApplicationBrief, namedNoticeFields, labelledSections } from "../src/application-brief.ts";
import { groupedApplicationPeriods, groundNoticePeriod } from "../src/notice-deadline.ts";
import { bodyMatcher } from "../src/retrieval.ts";
import { coverAspects, needsMore, questionFocus } from "../src/question-plan.ts";
import { officialBody } from "../src/documents.ts";
import { runCampusInfo } from "../src/campus-info.ts";
import { compareEndDates } from "../src/renderer/answer-copy.ts";
import type { Bundle } from "../src/documents.ts";
import type { Evidence } from "../src/contracts.ts";

const at = "2026-12-13T05:00:00Z";
const signal = new AbortController().signal;
function bundle(title: string, text: string, id = 1) {
  const b = officialBody(
    text,
    title,
    "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=" + id,
  );
  for (const p of b.passages) p.postedAt = "2026-12-01";
  return b;
}
const first = bundle(
  "2027-1학기 복학신청 안내",
  "신청기간 2027.1.4. ~ 1.29. ○ 신청방법 : 학교 홈페이지 로그인 ➜ 복학신청 ○ 복학문의: 학사팀(041-580-0000)",
);
const second = bundle(
  "2027-1학기 재입학 신청 안내",
  "신청기간 2027.1.4. ~ 1.15. 3. 제출서류 : 신청서 1부. 학적부 1부. 4. 신청방법 : 지도교수 면담 ➜ 학과사무실 제출 5. 발 표 : 2027.1.29.",
  2,
);
const read = (text: string, docs: Bundle[]) =>
  readApplicationBrief(
    {
      async search(q, abort, scope, options) {
        return {
          bundles: docs.filter((b, id) =>
            options?.accepts?.({
              boardId: 2,
              id,
              posted: b.passages[0].postedAt!,
              modified: "v",
              pinned: false,
              title: b.title,
            }),
          ),
        };
      },
    },
    { text, seen: "unknown", kind: "text" },
    signal,
    at,
  );

test("같은 학기 두 업무의 시작, 마감, 출처를 독립적으로 대조", async () => {
  const old = bundle("2026-2학기 재입학 신청 안내", "신청기간 2026.8.3. ~ 8.7.", 3);
  const future = bundle("2027-1학기 재입학 신청 안내", "신청기간 2027.1.2. ~ 1.21.", 4);
  future.passages[0].postedAt = "2027-01-01";
  const r = await read("다음 학기 복학이랑 재입학 신청 기간 비교해줘", [second, old, future, first]);
  assert.equal(r?.scopeLabel, "2027학년도 1학기");
  assert.deepEqual(
    r?.sections.map((s) => s.evidence[0].url),
    [first.url, second.url],
  );
  assert.deepEqual(
    r?.sections.map((s) => s.period?.end),
    ["2027년 1월 29일 · 시각 미표기", "2027년 1월 15일 · 시각 미표기"],
  );
  assert.match(compareEndDates(r!.sections)!, /재입학 신청.*14일/);
  assert.equal(r!.format, "comparison");
});
test("한쪽의 자료가 없거나 서로 다른 학기면 마감 차이를 계산하지 않음", async () => {
  const r = await read("다음 학기 복학과 재입학 일정 비교해줘", [first]);
  assert.equal(r?.sections.length, 2);
  assert.equal(r!.sections[1].period, undefined);
  assert.equal(compareEndDates(r!.sections), undefined);
  const other = bundle("2026-2학기 전과 신청 안내", "신청기간 2026.7.1. ~ 7.5.", 3);
  const mismatch = await read("전과와 재입학 신청 기간 비교해줘", [other, second]);
  assert.equal(mismatch?.sections.length, 0);
  assert.match(mismatch!.followUp!, /학기/);
});
test("제목과 본문 첫 줄의 적용 학기가 다르면 일정을 확정하지 않음", async () => {
  const b = bundle("2027-1학기 복수전공 신청 안내", "2026-2학기 복수전공 신청 안내 신청기간 2027.1.4. ~ 1.15.");
  const r = await read("다음 학기 복수전공 신청 기간은?", [b]);
  assert.equal(r!.sections[0].period, undefined);
  assert.match(r!.sections[0].text, /제목.*2027.*본문.*2026/);
  assert.ok(b.passages[0].text.includes(r!.sections[0].evidence[0].quote));
});
test("기간이랑 방법처럼 명사를 생략해도 금액이나 다른 일정과 섞지 않음", async () => {
  const r = await read("복학 신청 기간이랑 방법, 연락처 알려줘", [first]);
  assert.deepEqual(
    r?.sections.map((r) => r.heading),
    ["신청 기간", "신청 방법", "연락처"],
  );
  const s = await read("다음 학기 재입학 신청 기간, 제출서류와 신청방법 알려줘", [second]);
  assert.equal(s!.sections[1].text, "신청서 1부. 학적부 1부.");
  assert.doesNotMatch(s!.sections[2].text, /발 표|1\.29/);
  assert.ok(s!.sections.every((x) => x.evidence.every((e) => second.passages[0].text.includes(e.quote))));
});
const table =
  "구분 재학생 복학생 / 재입학생 신청기간 26.12.1.(화) ~ 12.18.(금) 27.1.4.(월) ~ 1.15.(금) 제출장소 신청학과";
const proof: Evidence = { kind: "official", title: "2027-1학기 전과 신청 안내", quote: table };
test("대상 순서와 날짜 두 쌍, 요일을 검증하고 원문 표기를 보존", async () => {
  const rows = groupedApplicationPeriods(proof, at)!;
  assert.deepEqual(
    rows.map((r) => r.label),
    ["재학생", "복학생/재입학생"],
  );
  assert.ok(rows.every((r) => table.includes(r.schedule.evidence[0].quote)));
  const doc = bundle(proof.title, table);
  const r = await read("다음 학기 복학생 전과 신청 기간 알려줘", [doc]);
  assert.equal(r?.sections.length, 1);
  assert.match(r!.sections[0].period!.end!, /2027년 1월 15일/);
  for (const quote of [
    table.replace("1.15.(금)", "1.15.(월)"),
    table.split("27.1")[0],
    table.replace("복학생", "재학생"),
  ]) {
    assert.deepEqual(groupedApplicationPeriods({ ...proof, quote }, at), []);
  }
  assert.equal(groundNoticePeriod("2027-1학기 전과 신청 기간", [proof], at), undefined);
});
test("낯선 사업 이름과 구어체 요청을 분리하고 한 공지 안에서 항목별로 답변", async () => {
  const q = "스마트팜 체험은 누가 참여할 수 있고 뭘 챙겨야 돼? 돈은 얼마야?";
  assert.equal(questionFocus(q), "스마트팜 체험");
  assert.deepEqual(
    [
      ...bodyMatcher(
        questionFocus(q)!,
        new Map([
          ["x", "스마트팜 체험"],
          ["y", "참여 대상 비용"],
        ]),
      ).hits,
    ],
    ["x"],
  );
  const b = bundle("스마트팜 체험 참가 모집", "신청 대상 : 본교 재학생 ○ 준비물 : 학생증 사본 1부 ○ 참가비 : 무료");
  const r = await runCampusInfo(
    { search: async () => ({ bundles: [], missed: 0, departments: [] }) },
    { ask: async () => assert.fail("불필요한 모델 호출") },
    q,
    signal,
    at,
    { search: async () => ({ bundles: [b] }) },
  );
  assert.deepEqual(
    r.sections.map((s) => s.text),
    ["본교 재학생", "학생증 사본 1부", "무료"],
  );
  assert.equal(namedNoticeFields(q, [b, bundle("스마트팜 체험 추가모집", "참가비 : 2000원", 3)]), undefined);
  assert.deepEqual(labelledSections([{ ...proof, extraction: "ocr", quote: "참가비 : 9900원" }], ["금액"]), []);
});
test("같은 항목이 반복돼도 다른 근거를 위한 자리를 확보하고 OCR과 제목만으로 조사를 끝내지 않음", () => {
  const q = "2027-1학기 푸른별 캠프 참가비와 제출 서류, 신청 대상 알려줘";
  const one = { kind: "official", title: "2027-1학기 푸른별 캠프", text: "참가비 5,000원" };
  const docs = { ...one, text: "제출 서류는 증명서 1부" };
  const eligible = { ...one, text: "신청 대상은 재학생" };
  const selected = coverAspects(
    [one, one, one, { ...docs, title: "2026-2학기 캠프" }, { ...docs, extraction: "ocr" }, eligible, docs],
    q,
    3,
  );
  assert.deepEqual(new Set(selected), new Set([one, docs, eligible]));
  assert.equal(
    needsMore(q, [{ passages: [one, eligible, { ...docs, extraction: "ocr" }, { ...one, text: "제출 서류" }] }]),
    true,
  );
  assert.equal(needsMore(q, [{ passages: selected }]), false);
});
