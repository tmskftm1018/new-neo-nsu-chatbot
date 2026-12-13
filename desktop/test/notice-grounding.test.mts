import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateNoticeGrounding } from "../scripts/evaluate-notice-grounding.mjs";
import { groundNoticeDeadline, groundNoticePeriod } from "../src/notice-deadline.ts";
import { readExplicitRevisedNotice, resolveRevisedNotice } from "../src/notice-revisions.ts";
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

test("an old-to-new application row preserves the original and changed periods without using the adjacent review date", () => {
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=105818";
  const title = "2026학년도 2학기 선원가족장학사업 장학생 모집 접수기간 연장 안내";
  const quote = "3. 접수기간 - 구분 : 당초 → 변경 - 접수 : 2026. 9. 1. ~ 2026. 10. 23. → 2026. 9. 1. ~ 2026. 10. 30. - 심사 및 선발 : 2026. 11. 3.";
  const at = "2026-12-10T12:00:00+09:00";
  const evidence = { kind: "official", url, title, quote, postedAt: "2026-10-29 09:42:56" } satisfies Evidence;
  const question = "2026학년도 2학기 선원가족장학사업 최종 신청 마감";
  assert.equal(groundNoticePeriod(question, [evidence], at)?.end, "2026년 10월 30일 · 시각 미표기");
  assert.equal(groundNoticePeriod(question, [evidence], at)?.revision, "기간 연장 공지 반영");
  assert.equal(groundNoticePeriod(question.replace("최종", "원래"), [evidence], at)?.end, "2026년 10월 23일 · 시각 미표기");
  const deadline = groundNoticeDeadline({ label: "신청 마감", claim: "신청 마감" }, question, [evidence], true);
  assert.equal(deadline?.status, "supported");
  assert.match(deadline?.reason ?? "", /10월 30일/);
  assert.doesNotMatch(deadline?.evidence?.[0].quote ?? "", /심사 및 선발/);
  const incomplete = { ...evidence, quote: quote.replace("2026. 9. 1. ~ 2026. 10. 30.", "추후 안내") };
  assert.equal(groundNoticePeriod(question, [incomplete], at), undefined);
  assert.equal(groundNoticeDeadline({ label: "신청 마감", claim: "신청 마감" }, question, [incomplete], true)?.status, "unknown");
});

test("a request for both deadlines compares the grounded dates and links the shared official row once", async () => {
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=105818";
  const title = "2026학년도 2학기 선원가족장학사업 장학생 모집 접수기간 연장 안내";
  const text = "접수기간 - 구분 : 당초 → 변경 - 접수 : 2026. 9. 1. ~ 2026. 10. 23. → 2026. 9. 1. ~ 2026. 10. 30.";
  const post = { url, title, posted: "2026-10-29", bodyRead: true, bundle: { title, url, links: [], notices: [], passages: [
    { id: "", title, url, kind: "official" as const, text },
  ] } };
  const checkedAt = "2026-12-10T12:00:00+09:00";
  const subject = "남서울대 2026학년도 2학기 선원가족장학사업 장학금 신청";
  const original = "2026년 10월 23일 · 시각 미표기";
  const revised = "2026년 10월 30일 · 시각 미표기";
  for (const question of [
    subject + "은 원래 언제까지였고, 연장된 뒤 최종 마감은 언제였어?",
    subject + " 연장 전후 마감 비교해줘.",
    subject + " 기존 마감과 변경 후 마감 알려줘.",
  ]) {
    const schedule = resolveRevisedNotice([post], question, checkedAt)?.schedule;
    assert.equal(schedule?.originalEnd, original, question);
    assert.equal(schedule?.end, revised, question);
    assert.equal(schedule?.evidence.length, 1);
    assert.equal(schedule?.evidence[0].url, url);
  }
  for (const [question, end] of [[subject + " 연장 전이 언제였어?", original], [subject + " 최종 마감", revised]]) {
    const schedule = resolveRevisedNotice([post], question, checkedAt)?.schedule;
    assert.equal(schedule?.originalEnd, undefined);
    assert.equal(schedule?.end, end);
  }
  const originalOnly = await readExplicitRevisedNotice({ async search() {
    return { bundles: [], recentPosts: [post] };
  } }, { kind: "text", text: subject + " 기존 마감이 언제였어?", seen: "unknown" }, new AbortController().signal, checkedAt);
  assert.equal(originalOnly?.schedule?.end, original);
  assert.equal(originalOnly?.schedule?.originalEnd, undefined);
});

test("a newer unread same-program correction holds the deadline and links both public posts", () => {
  const title = "2026학년도 2학기 교내 검토용 장학금 안내";
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=41";
  const correctedUrl = url.replace("=41", "=42");
  const posts = [
    { url, title, posted: "2026-11-01", bodyRead: true, bundle: { title, url, links: [], notices: [], passages: [
      { id: "", title, url, kind: "official" as const, text: "신청기간 2026년 12월 1일 ~ 2026년 12월 11일까지" },
    ] } },
    { url: correctedUrl, title: title + "(기간 정정)", posted: "2026-12-05", bodyRead: false },
  ];
  const question = "2026학년도 2학기 교내 검토용 장학금 최종 마감";
  const check = resolveRevisedNotice(posts, question, "2026-12-10T12:00:00+09:00");
  assert.equal(check?.schedule?.end, undefined);
  assert.equal(check?.schedule?.status, "변경 공지의 신청 마감 확인 필요");
  assert.deepEqual(check?.schedule?.evidence.map(row => row.url), [correctedUrl, url]);
  assert.equal(resolveRevisedNotice(posts, question.replace("최종", "원래"), "2026-12-10T12:00:00+09:00")?.schedule?.end,
    "2026년 12월 11일 · 시각 미표기");
  const both = resolveRevisedNotice(posts, question.replace("최종 마감", "정정 전·후 마감"), "2026-12-10T12:00:00+09:00");
  assert.equal(both?.schedule?.originalEnd, "2026년 12월 11일 · 시각 미표기");
  assert.equal(both?.schedule?.end, undefined);
  assert.equal(both?.schedule?.status, "변경 공지의 신청 마감 확인 필요");
  assert.ok(both?.schedule?.evidence.some(proof => proof.url === correctedUrl));
});

test("a comparison with no matching correction holds both dates instead of promoting an older post", async () => {
  const title = "2026학년도 2학기 교내 검토용 장학금 안내";
  const url = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=41";
  const result = await readExplicitRevisedNotice({ async search() {
    return { bundles: [], recentPosts: [{ url, title, posted: "2026-11-01", bodyRead: false }] };
  } }, { kind: "text", text: title + " 연장 전후 마감 비교해줘.", seen: "unknown" }, new AbortController().signal);
  assert.equal(result?.schedule?.originalEnd, null);
  assert.equal(result?.schedule?.end, undefined);
  assert.deepEqual(result?.schedule?.evidence.map(proof => proof.url), [url]);
});

test("identical extension announcements on two boards require the same application dates", () => {
  const title = "[2027-1학기 재학생 엘림생활관 사생모집 공고](연장)";
  const main = "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=186&board_content_id=104808";
  const dorm = "https://elimdorm.nsu.ac.kr/?m1=page_board_detail&menu_id=28&board_content_id=14412";
  const post = (url: string, posted: string, day: number) => ({
    url, title, posted, bodyRead: true, bundle: { title, url, links: [], notices: [], passages: [
      { id: "", title, url, kind: "official" as const, text: "모집일정 인터넷 접수 2026년 11월 2일~11월 " + day + "일, 17:00까지" },
    ] },
  });
  const question = "2027학년도 1학기 재학생 엘림생활관 연장된 신청 마감 언제야?";
  const checkedAt = "2026-12-10T12:00:00+09:00";
  const board = post(main, "2026-10-23", 27);
  const same = resolveRevisedNotice([board, post(dorm, "2026-10-21", 27)], question, checkedAt);
  assert.equal(same?.schedule?.end, "2026년 11월 27일 17:00");
  assert.deepEqual(same?.schedule?.evidence.map(proof => proof.publisherUrl), [main, dorm]);
  const different = resolveRevisedNotice([board, post(dorm, "2026-10-21", 29)], question, checkedAt);
  assert.equal(different?.schedule?.end, undefined);
  assert.match(different?.schedule?.status ?? "", /마감이 달라/);
});
