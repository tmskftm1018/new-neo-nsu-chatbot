import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateNoticeGrounding } from "../scripts/evaluate-notice-grounding.mjs";
import { groundNoticeDeadline, groundNoticePeriod } from "../src/notice-deadline.ts";
import type { Evidence } from "../src/contracts.ts";

test("an extended image-only deadline needs a matching official title and a corroborated OCR line", () => {
  const line = "04 、 신청기간 2026.11.16.(월) ~ 12.4.(금) 23시까지 기한엄수";
  const example: Evidence = {
    kind: "official", extraction: "ocr", quote: line, ocrDeadlineLines: [line],
    title: "2026 겨울방학 국가근로 희망자 신청 안내(기간연장 ~12.4.(금))",
    url: "https://www.nsu.ac.kr/api/file/get?path=html_editor/test.png",
    publisherUrl: "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=106167",
  };
  const search = "겨울방학 국가근로 연장 공지의 최종 마감일과 시각";
  const item = { label: "최종 마감일", claim: search };
  const result = groundNoticeDeadline(item, search, [example], true);
  assert.equal(result?.status, "supported");
  assert.match(result?.reason ?? "", /2026년 12월 4일 23:00/);
  assert.equal(groundNoticeDeadline(item, search, [{ ...example, ocrDeadlineLines: [] }], true)?.status, "unknown");
  assert.equal(groundNoticeDeadline(item, search, [{ ...example, title: example.title.replace("12.4.", "12.5.") }], true)?.status, "unknown");
  assert.equal(groundNoticeDeadline({ ...item, claim: "복학 마감" }, "복학 최종 마감", [example], true)?.status, "unknown");
});
test("notice deadline checks block or correct incorrect model drafts without blocking answerable fixtures", async () => {
  const report = await evaluateNoticeGrounding();
  assert.equal(report.wrongConfirmed, 0, JSON.stringify(report.rows.filter(row => row.outcome === "wrongConfirmed")));
  assert.equal(report.unexpectedWithheld, 0);
  assert.equal(report.correct, 8);
});

test("a date in the official sentence cannot validate an invented hour or a nonexistent day", () => {
  const base = { title: "2026학년도 2학기 장학금 안내", kind: "official" } satisfies Pick<Evidence, "title" | "kind">;
  const item = { label: "신청 마감일", claim: "신청 마감은 몇 시인가요?" };
  const preferred = groundNoticeDeadline(item, item.claim, [{ ...base, quote: "접수 마감: 2026년 12월 18일" }], true);
  assert.equal(preferred?.status, "unknown");
  const invalid = groundNoticeDeadline(item, item.claim, [{ ...base, quote: "접수 마감: 2026년 2월 30일 18:00" }], true);
  assert.equal(invalid?.status, "unknown");
});

test("return-to-school dates exclude course and registration periods and report a past term as closed", () => {
  const q = "2026학년도 2학기 복학 일정 알려줘";
  const proof = {
    kind: "official", title: "2026-2학기 복학신청 안내",
    url: "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=100706",
    quote: "신청기간 : 2026.7.1.(수) ~ 7.31.(금) 수강 신청기간 2026.8.18.(화) ~ 8.21.(금) 등록기간 2026.8.24.(월) ~ 8.27.(목)",
  } satisfies Evidence;
  const result = groundNoticePeriod(q, [proof], "2026-12-06T10:00:00+09:00");
  assert.match(result?.start ?? "", /2026년 7월 1일 · 시각 미표기/);
  assert.match(result?.end ?? "", /2026년 7월 31일 · 시각 미표기/);
  assert.equal(result?.status, "접수 종료");
  assert.equal(groundNoticePeriod(q, [proof], "2026-07-31T10:00:00+09:00")?.status, "접수 시각 미표기");
  assert.equal(groundNoticePeriod(q.replace("2학기", "1학기"), [proof], "2026-12-06T10:00:00+09:00"), undefined);
});

test("course registration resolves the next-day deadline from the requested grade and round", () => {
  const question = "남서울대 2026학년도 2학기 수강신청에서 3학년 1차 수강신청 시작과 마감 날짜·시각을 알려줘.";
  const at = "2026-08-19T12:00:00+09:00";
  const proof = {
    kind: "official", title: "2026-2 수강신청 안내(공통)",
    url: "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=102709",
    quote: "￭ 1차 기간 •4,5학년 : 2026. 8. 18.(화) 10:00 ∼ 다음날 09:00 •3학년 : 2026. 8. 19.(수) 10:00 ∼ 다음날 09:00 " +
      "•2학년 : 2026. 8. 20.(목) 10:00 ∼ 다음날 09:00 ￭ 2차 기간 •전체 : 2026. 8. 24.(월) 10:00 ~ 다음날 09:00",
  } satisfies Evidence;
  const answer = groundNoticePeriod(question, [proof], at);
  assert.equal(answer?.start, "2026년 8월 19일 10:00");
  assert.equal(answer?.end, "2026년 8월 20일 09:00");
  assert.match(answer?.evidence[0].quote ?? "", /3학년/);
  assert.equal(groundNoticePeriod(question.replace("2학기", "1학기"), [proof], at), undefined);
  assert.equal(groundNoticePeriod(question.replace("1차", "2차"), [proof], at), undefined);
  assert.equal(groundNoticePeriod(question, [{ ...proof, quote: "•3학년 : 2026. 8. 19.(수) 10:00 ∼ 다음날 09:00" }], at), undefined);
});

test("only a later published correction within the same notice scope supersedes an earlier interval", () => {
  const q = "2026학년도 2학기 교내 검토용 장학금 신청 기간 알려줘";
  const original = {
    kind: "official", title: "2026학년도 2학기 교내 검토용 장학금 안내",
    url: "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=901",
    quote: "신청 기간: 2026년 12월 1일 09:00부터 2026년 12월 10일 18:00까지",
    postedAt: "2026-11-20 09:00:00", modifiedAt: "2026-11-20 09:00:00",
  } satisfies Evidence;
  const extended = {
    ...original, title: "2026-2학기 교내 검토용 장학금 안내(기간 연장)",
    url: original.url.replace("=901", "=902"),
    quote: "신청 기간: 2026년 12월 1일 09:00부터 2026년 12월 18일 18:00까지",
    postedAt: "2026-11-27 10:00:00",
  };
  const effective = groundNoticePeriod(q, [original, extended], "2026-12-18T18:00:01+09:00");
  assert.equal(effective?.end, "2026년 12월 18일 18:00");
  assert.equal(effective?.revision, "기간 연장 공지 반영");
  assert.equal(effective?.status, "접수 종료");
  for (const changed of [
    { ...extended, title: original.title, modifiedAt: "2026-12-01T12:00:00+09:00" },
    { ...extended, postedAt: original.postedAt },
    { ...extended, url: extended.url.replace("menu_id=189", "menu_id=187") },
  ]) {
    const ambiguous = groundNoticePeriod(q, [original, changed], "2026-12-06T10:00:00+09:00");
    assert.equal(ambiguous?.end, undefined);
    assert.equal(ambiguous?.evidence.length, 2);
  }
});
