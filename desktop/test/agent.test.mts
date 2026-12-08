import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibility, scores } from "../src/contracts.ts";
import { runNotice } from "../src/agent.ts";
import { checkRef, selectContext } from "../src/documents.ts";
import { sampleDependencies, sampleNotice } from "../src/fixtures.ts";

const signal = () => new AbortController().signal;

test("notice uses PDF page 3 and eligibility changes without an API call", async () => {
  const result = await sampleNotice(signal());
  assert.equal(result.items[0].status, "contradicted");
  assert.equal(result.items[0].evidence[0].page, 3);
  assert.equal(result.items[0].evidence[0].fileName, "장학금_모집요강.pdf");
  assert.deepEqual(scores(result.items), { matched: 67, coverage: 100 });
  assert.equal(eligibility(result.conditions, { year: 2 }), "확인된 요건 불충족");
  assert.equal(eligibility(result.conditions, { year: 1, enrolled: true }), "확인된 요건 충족");
  assert.equal(eligibility(result.conditions, { year: 1 }), "추가 확인 필요");
});

test("KakaoTalk relative date is held and searches stay within the harness limit", async () => {
  const { reader, providers, counts } = sampleDependencies();
  const result = await runNotice(reader, providers, { kind: "kakao", text: "장학금 신청은 이번 금요일까지예요.", seen: "forwarded" }, signal());
  assert.equal(result.items.find(item => item.id === "2")?.status, "unknown");
  assert.ok(result.notes.some(note => note.includes("사용자 제공 카카오톡")));
  assert.ok(counts.search <= 2);
});

test("a citation from another page cannot certify a claim", () => {
  const { passages } = selectContext([], [{ id: "", title: "요강", text: "신청 대상은 1학년 재학생입니다.", page: 3, kind: "official" }], "대상");
  assert.equal(checkRef({ passageId: "p2", quote: "신청 대상은 1학년 재학생입니다.", translation: "" }, passages), undefined);
  assert.equal(checkRef({ passageId: "p1", quote: "신청 대상은 2학년 재학생입니다.", translation: "" }, passages), undefined);
});
