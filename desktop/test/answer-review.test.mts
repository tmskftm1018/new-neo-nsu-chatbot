import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { officialBody, checkRef } from "../src/documents.ts";
import { runCampusInfo } from "../src/campus-info.ts";
import { investigation } from "../src/investigation.ts";
import { groundedText } from "../src/evidence-checks.ts";
import { reviewText, sameTerm, clarification } from "../src/answer-review.ts";
import { runNotice } from "../src/agent.ts";
import { sampleDependencies } from "../src/fixtures.ts";
import { shareText } from "../src/renderer/share.ts";

const signal = new AbortController().signal;
const url = "https://www.nsu.ac.kr/fixture/";
const title = "푸른별 프로그램";
const proof = (quote: string) => ({ title, kind: "official" as const, url, quote });
const run = () => investigation({ boards: 0, webCalls: 0, modelCalls: 0, pages: 0, stage: "", elapsed: 0 });
const ref = (quote: string) => ({ passageId: "p1", quote, translation: "등록금이 무료입니다." });
async function ask(
  body: string,
  answer: string,
  cite: string,
  question = "푸른별 프로그램",
  heading = "안내",
  format = "overview",
) {
  const trace = run();
  let calls = 0;
  const result = await runCampusInfo(
    {
      async search() {
        return { bundles: [officialBody("<p>" + body + "</p>", title, url)], missed: 0, departments: [] };
      },
    },
    {
      async ask(_prompt, schema) {
        calls++;
        return schema.parse({
          title,
          format,
          sections: [{ heading, text: answer, refs: [ref(cite)] }],
          followUp: "학번과 전화번호를 보내 주세요.",
        });
      },
    },
    question,
    signal,
    undefined,
    undefined,
    trace,
  );
  assert.equal(calls, 1);
  assert.equal(result.followUp, undefined);
  return { result, review: trace.stats.review };
}

test("수치·기간·조건 요약의 정답과 오답을 같은 원문으로 대조", () => {
  const rows = ["answer-check-cases.json", "answer-additional-cases.json"].flatMap((name) =>
    JSON.parse(readFileSync(new URL("../scripts/" + name, import.meta.url), "utf8")),
  );
  for (const [expected, quote, answer] of rows)
    assert.equal(groundedText("", answer, [proof(quote)]), expected, answer);
});
test("근거 없는 뒷문장과 번역은 제거하고 인용된 첫 문장은 유지", async () => {
  const q = "참가비는 3만원입니다.";
  const { result, review } = await ask(q, q + " 제출 서류는 신분증입니다.", q);
  assert.equal(result.sections[0].text, q);
  assert.equal(result.sections[0].evidence[0].translation, undefined);
  assert.equal(review?.filtered, 1);
  const shared = shareText({ id: "x", result });
  assert.doesNotMatch(shared, /신분증|등록금|학번/);
  assert.match(shared, /3만원/);
});
test("예외를 잘라 일반화하거나 절차의 중간 단계를 생략하지 않음", async () => {
  const q = "재학생은 참여할 수 있습니다.";
  assert.equal((await ask(q, q + " 단, 1학년은 제외합니다.", q)).result.sections.length, 0);
  assert.equal(
    (await ask(q, q + " 방문 신청서를 제출합니다.", q, "참여 방법", "안내", "steps")).result.sections.length,
    0,
  );
});
test("인용하지 않은 같은 안내의 충돌도 원문 두 개를 제시하고 한 값으로 결정하지 않음", async () => {
  const q = "참가비는 3만원입니다.";
  const { result } = await ask(q + " 참가비는 5만원입니다.", q, q);
  assert.match(result.sections[0].heading, /달라요/);
  assert.doesNotMatch(result.sections[0].text, /3만원|5만원/);
  assert.equal(result.sections[0].evidence.length, 2);
  assert.equal((await ask(q + " 참가비는 30,000원입니다.", q, q)).result.sections[0].text, q);
  assert.equal((await ask(q + " 졸업생 참가비는 5만원입니다.", q, q)).result.sections[0].text, q);
});
test("같은 공식 페이지의 누락된 항목을 보충하고 요청 순서를 유지", async () => {
  const q = "신청 방법: 학생포털 온라인 신청";
  const { result, review } = await ask(
    "참가비: 3만원 " + q,
    q,
    q,
    "푸른별 비용과 신청 방법, 제출 서류",
    "신청 방법",
  );
  assert.equal(review?.filled, 1);
  assert.match(result.sections[0].heading, /금액/);
  assert.equal(result.sections[0].text, "참가비: 3만원");
  assert.equal(result.sections[1].text, q);
  assert.match(result.notes.join(" "), /제출 서류/);
  assert.doesNotMatch(result.notes.join(" "), /금액/);
});
test("상충하는 원문 보충 금지, 학기 혼합과 민감한 후속 질문 차단", async () => {
  const q = "신청 방법: 학생포털 온라인 신청";
  const { result } = await ask("참가비: 3만원 참가비: 2만원 " + q, q, q, "푸른별 비용과 신청 방법", "신청 방법");
  assert.equal(result.sections.length, 1);
  assert.match(result.notes.join(" "), /금액/);
  assert.equal(sameTerm("2027학년도 1학기", { title: "2026학년도 2학기", quote: q }), false);
  assert.equal(sameTerm("2027학년도 1학기", { title, quote: "2027학년도 2학기 " + q }), false);
  assert.equal(clarification("학과와 비밀번호를 알려 주세요."), undefined);
  assert.equal(clarification("어떤 학과인가요?"), "어느 학과 기준으로 확인할까요?");
});
test("다른 근거에서 허용 여부와 대상·수치를 가져와 하나의 사실로 합치지 않음", () => {
  assert.equal(
    reviewText("신청 대상", "재학생은 20만원을 받을 수 있습니다.", [
      proof("재학생은 혜택을 받을 수 있습니다."),
      proof("지원금은 20만원입니다."),
    ]),
    undefined,
  );
  assert.equal(groundedText("참가비", "무료입니다.", [proof("참가비 무료 아님")]), false);
  assert.equal(
    groundedText("일정", "접수 기간은 3월 5일부터 3월 2일까지입니다.", [
      proof("접수 기간은 3월 2일부터 3월 5일까지입니다."),
    ]),
    false,
  );
});
test("인용 앞에서 최소 조건을 자르거나 뒤의 부정문을 자르면 거부", () => {
  for (const [text, quote] of [
    ["최소 12학점 이수", "12학점 이수"],
    ["신청 비용 무료가 아님", "신청 비용 무료"],
  ]) {
    assert.equal(
      checkRef(ref(quote), new Map([["p1", { id: "p1", kind: "official" as const, text, title, url }]])),
      undefined,
    );
  }
});
test("공지 검증에서도 이용료가 서로 다르면 모의 AI의 일치 판정을 덮어씀", async () => {
  const q = "이용료는 2000원입니다.";
  const b = officialBody("<p>" + q + " 이용료는 5000원입니다.</p>", title, url);
  const outputs = [
    { title, query: "푸른별", items: [{ id: "1", label: "이용료", claim: "이용료는 얼마인가요?" }] },
    { items: [{ id: "1", status: "supported", reason: q, refs: [ref(q)] }] },
  ];
  const result = await runNotice(
    sampleDependencies().reader,
    {
      async ask(_, schema) {
        return schema.parse(outputs.shift());
      },
      async search() {
        assert.fail();
      },
    },
    { text: "푸른별 이용료는 얼마인가요?", kind: "text", seen: "unknown", verify: true },
    signal,
    undefined,
    {
      async direct() {
        return undefined;
      },
      async search() {
        return { bundles: [b] };
      },
    },
    false,
  );
  assert.equal(result.items[0].status, "conflict");
  assert.equal(result.items[0].evidence.length, 2);
});
