import assert from "node:assert/strict";
import { test } from "node:test";
import { eligibility, scores } from "../src/contracts.ts";
import { runNotice } from "../src/agent.ts";
import { checkRef, officialBody, selectContext } from "../src/documents.ts";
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

test("a named seasonal exchange excludes a winter notice even if the model searches for it", async () => {
  const makeNotice = (id: number, title: string, limit: number) => officialBody(
    "<p>학기당 최대 " + limit + "학점까지 신청할 수 있습니다.</p>", title,
    "https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=187&board_content_id=" + id);
  const winter = makeNotice(21, "2026학년도 동계 계절학기 학점교류 안내", 8);
  const summer = makeNotice(22, "2026학년도 하계 계절학기 학점교류 안내", 6);
  const regular = makeNotice(23, "2026학년도 하계 계절학기 본교 개설 안내", 10);
  const { reader } = sampleDependencies();
  let calls = 0;
  const result = await runNotice(reader, {
    async search() { assert.fail("The official campus notice is already available."); },
    async ask(prompt, schema) {
      if (++calls === 1) return schema.parse({
        title: "계절학기 학점교류", query: "동계 계절학기", alternateQuery: "동계",
        items: [{ id: "1", label: "최대 학점", claim: "최대 신청 학점" }],
      });
      assert.match(prompt, /하계 계절학기 학점교류/);
      assert.doesNotMatch(prompt, /동계 계절학기|하계 계절학기 본교 개설/);
      return schema.parse({
        items: [{ id: "1", status: "supported", reason: "최대 6학점", refs: [{ passageId: "p1", quote: summer.passages[0].text }] }],
        conditions: [],
      });
    },
  }, { kind: "text", text: "2026학년도 하계 계절학기 학점교류의 최대 학점 알려줘.", seen: "unknown" }, signal(),
  "2026-12-12T12:00:00+09:00", {
    async direct() { return undefined; },
    async search(query, _signal, _scope, options) {
      assert.equal(query, "2026학년도 하계 계절학기 학점교류");
      const entry = { id: 22, boardId: 2, title: summer.title, pinned: false, posted: "2026-05-01", modified: "2026-05-01" };
      assert.equal(options?.accepts?.(entry), true);
      assert.equal(options?.accepts?.({ ...entry, title: winter.title }), false);
      return { bundles: [winter, regular, summer] };
    },
  }, false);
  assert.equal(result.items[0].evidence[0].url, summer.url);
});
