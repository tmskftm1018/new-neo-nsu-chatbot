import { test } from "node:test";
import assert from "node:assert/strict";
import { allTimesMissing, historyLabel, answerBlocks, answerTokens } from "../src/renderer/answer-layout.ts";

test("날짜·시각 및 자격의 제한 조건을 하나로 읽고 원문은 보존", () => {
  const line =
    "마감은 2026년 12월 4일(금) 오후 5시 30분, 기준은 12학점 이상, 대출은 최대 5권, 비용은 30,000원입니다.";
  const tokens = answerTokens(line);
  assert.equal(tokens.map((t) => t.value).join(""), line);
  assert.deepEqual(
    tokens.filter((t) => t.strong).map((t) => t.value),
    ["2026년 12월 4일(금) 오후 5시 30분", "12학점 이상", "최대 5권", "30,000원"],
  );
});
test("본문 중간의 목록 앞뒤로 설명, 예외와 순서 번호를 유지", () => {
  const blocks = answerBlocks(
    "준비물을 확인하세요.\n- 신청서\n• 학생증\n단, 대리 신청은 불가합니다.\n1. 본인 확인",
  );
  assert.deepEqual(
    blocks.map((b) => b.list),
    [false, true, false, false],
  );
  assert.deepEqual(blocks[1].lines, ["신청서", "학생증"]);
  assert.match(blocks[2].lines[0], /불가/);
  assert.match(blocks[3].lines[0], /^1\./);
});
test("공식 링크와 연락처 숫자는 날짜로 강조하지 않음", () => {
  const text = "문의 041-000-0000 · https://www.nsu.ac.kr/?id=12345";
  assert.deepEqual(answerTokens(text), [{ value: text, strong: false }]);
});
test("반복되는 학기 정보는 질문과 분리하고 명시한 시각은 숨기지 않음", () => {
  assert.deepEqual(historyLabel("2027학년도 1학기 재입학 준비물"), {
    topic: "재입학 준비물",
    period: "2027학년도 1학기",
  });
  assert.equal(historyLabel("2027학년도 모집요강").topic, "2027학년도 모집요강");
  const a = { start: "2027년 1월 4일 · 시각 미표기", end: "2027년 1월 29일 · 시각 미표기" };
  assert.equal(allTimesMissing([a, a]), true);
  assert.equal(allTimesMissing([a, undefined]), false);
  assert.equal(allTimesMissing([a, { ...a, end: "2027년 1월 15일 17:00" }]), false);
});
