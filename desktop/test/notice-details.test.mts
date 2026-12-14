import test from "node:test";
import assert from "node:assert/strict";
import { readNoticeDetails } from "../src/notice-details.ts";
import { readExplicitSchoolSchedule } from "../src/agent.ts";
import { relatedDepartments } from "../src/nsu-departments.ts";
import { requestsThesisExamples } from "../src/campus-info-sources.ts";

const checked = "2026-12-14T01:00:00+09:00",
  signal = new AbortController().signal;
const postedAt = "2026-11-01 01:00:00";
const url =
  "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=11111";
const title = "2027-1학기 휴학 신청 안내";
const make = (text, titleOverride = title, urlOverride = url) => ({
  title: titleOverride,
  url: urlOverride,
  notices: [],
  links: [],
  passages: [
    {
      id: "",
      title: titleOverride,
      url: urlOverride,
      kind: "official",
      postedAt,
      text,
    },
  ],
});
const ask = (question, bundles, more = {}) =>
  readNoticeDetails(
    { search: async () => ({ bundles, ...more }) },
    { text: question, seen: "unknown", kind: "text" },
    signal,
    checked,
  );
const q = "2027년 1학기 휴학 공지에서 보관부서와 처리비용을 알려줘";
const original =
  "1. 보관부서 : 인문관 자료실 2. 처리비용 : 건당 300원 3. 신청기간 : 3월 1일 ~ 3월 4일";
test("unknown notice labels work without topic-specific value rules", async () => {
  const r = await ask(q, [make(original)]);
  assert.equal(r?.sections.length, 2);
  assert.match(r.sections[0].text, /인문관/);
  assert.match(r.sections[1].text, /300원/);
  for (const s of r.sections)
    for (const e of s.evidence) assert.ok(original.includes(e.quote));
});
test("ambiguous, untrusted, future and incomplete blocks cannot provide facts", async () => {
  for (const b of [
    make(original + " ○ 처리비용 : 500원"),
    make(original, "2026-1학기 휴학 신청 안내"),
    make(original, title, "https://nsu.ac.kr.example.com/test"),
    make(original, title + " (변경)"),
  ]) {
    assert.equal(await ask(q, [b]), undefined);
  }
  for (const override of [
    { postedAt: "2027-01-02" },
    { fileName: "form.hwp" },
    { extraction: "ocr" },
    { kind: "user" },
    { title: "과거 안내" },
  ]) {
    const b = make(original);
    Object.assign(b.passages[0], override);
    assert.equal(await ask(q, [b]), undefined);
  }
  assert.equal(await ask(q, [make(original)], { more: true }), undefined);
  assert.equal(
    await ask(q, [make(original), make(original + " 다른 내용")]),
    undefined,
  );
  assert.equal(
    await ask(q, [make(original)], {
      recentPosts: [{ title, posted: postedAt, bodyRead: false }],
    }),
    undefined,
  );
});
test("headings do not leak a previous event's dates or another round", async () => {
  const text =
    "수강 신청기간 ○ 1차 2.1. ~ 2.3. ○ 2차 2.5. ~ 2.7. 등록기간 ○ 3.2. ~ 3.4.";
  const r = await ask("2027년 1학기 휴학 안내에서 등록금 납부기간 언제야?", [
    make(text),
  ]);
  assert.match(r?.sections[0].text ?? "", /3\.2/);
  assert.doesNotMatch(r.sections[0].text, /2\.5/);
  for (const e of r.sections[0].evidence) assert.ok(text.includes(e.quote));
  const wrong = await ask(
    "2027년 1학기 휴학 안내에서 3차 수강 신청 기간 알려줘",
    [make(text)],
  );
  assert.equal(wrong, undefined);
});
test("never invent missing times, mix in-person with postal or confuse an unrelated month", async () => {
  const t = "2027학년도 수시 원서접수 안내";
  const b = make(
    "접수기간: 9.1 ~ 9.2 방문 제출 기간: 10.1 ~ 10.2 장소: 본관",
    t,
  );
  assert.equal(
    await ask("2027학년도 수시 인터넷 원서접수 마감 시각은?", [b]),
    undefined,
  );
  assert.equal(
    await ask("2027학년도 수시 추가서류 등기우편 제출 마감은?", [b]),
    undefined,
  );
  assert.equal(
    await ask("2027년 4월 휴학 때 제출하는 증명서?", [
      make("3월 입대자는 증명서 제출"),
    ]),
    undefined,
  );
});
test("documents requesting multiple items are not answered by a single unrelated field", async () => {
  const b = make("준비물 : 재학증명서, 신분증 ○ 기타 사항 : 없음");
  assert.equal(
    await ask("2027년 1학기 휴학 신청 준비물과 장소 알려줘", [b]),
    undefined,
  );
  const r = await ask("2027년 1학기 휴학 신청 준비물 알려줘", [b]);
  assert.match(r?.sections[0].text ?? "", /재학증명서, 신분증/);
});
test("department substring overlap and email subject vs thesis title", () => {
  assert.deepEqual(
    relatedDepartments("호텔경영학과 안내").map((d) => d[1]),
    ["호텔경영학과"],
  );
  assert.equal(relatedDepartments("경영학과와 호텔경영학과 비교").length, 2);
  assert.ok(!requestsThesisExamples("졸업작품 제출 이메일 제목 알려줘"));
  assert.ok(requestsThesisExamples("졸업논문 제목 예시 보여줘"));
});
test("a procedural question never exits through the date shortcut", async () => {
  assert.equal(
    await readExplicitSchoolSchedule(
      { search: async () => assert.fail("schedule call") },
      { kind: "text", seen: "unknown", text: "복학 신청서 제출해야 해?" },
      signal,
      checked,
    ),
    undefined,
  );
});
test("a missing subtitle and a contradictory semester are distinguished", async () => {
  const q = "2027-1학기 휴학 공지 제목과 본문 학기가 맞나요?";
  assert.equal(await ask(q, [make(original)]), undefined);
  const r = await ask(q, [make("2026-2학기 휴학 신청 안내 " + original)]);
  assert.match(r?.sections[0].text ?? "", /2026학년도 2학기/);
  assert.equal(r.sections.length, 1);
});
