import { test } from "node:test";
import assert from "node:assert/strict";
import { programScope, procedureQuote } from "../src/program-scope.ts";

test("a partial year or a missing round is insufficient for a scoped deadline", () => {
  const scope = programScope("2028학년도 2학기 주거안정장학금 2차 마감은 언제야?");
  for (const title of ["2023년 주거안정장학금 2차", "2028년 주거안정장학금 2차", "주거안정장학금 안내", "2028-2학기 주거안정장학금 안내"])
    assert.equal(scope?.accepts(title), false);
  assert.ok(scope?.accepts("2028-2학기 주거안정장학금 2차 안내"));
});
test("program identity, semester and round survive rewritten search strings", () => {
  const s = programScope("2027학년도 1학기 국가근로장학금 1차 신청");
  assert.ok(s.accepts("2027-1학기 국가근로 1차 안내"));
  for (const t of [
    "2027-1학기 국가장학금 1차 안내",
    "2026-1학기 국가근로 1차",
    "2027-1학기 국가근로 2차",
  ])
    assert.ok(!s.accepts(t));
  assert.ok(
    !programScope("다자녀 국가장학금 신청 방법").accepts("국가장학금 안내"),
  );
  assert.equal(programScope("국가장학금과 국가근로 비교"), undefined);
  assert.ok(
    programScope("내일배움카드 신청").accepts("국민내일배움카드 신청방법"),
  );
});
test("a complete ordered procedure is required before using a literal quote", () => {
  const summary =
    "공통 절차 STEP.1 회원 등록 STEP.2 가상서비스 신청 STEP.3 처리결과 확인";
  const source = summary + " STEP1. 먼저 등록합니다.";
  assert.equal(procedureQuote(source, "가상서비스"), summary);
  for (const s of [
    summary,
    source.replace("2", "3"),
    source.replace("등록", "제외"),
    source.replace("가상", "별도"),
  ])
    assert.equal(procedureQuote(s, "가상서비스"), undefined);
});
