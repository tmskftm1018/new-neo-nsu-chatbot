import { runNotice } from "../src/agent.ts";
import { noticePlanSchema } from "../src/contracts.ts";

const date = (day, time = "") => "2026년 12월 " + day + "일" + (time ? " " + time : "");
const exact = "신청 마감은 " + date(18) + "까지입니다.";
const q = "2026년 2학기 검토용 장학금 신청 마감일은 언제인가요?";
const c = (id, quote, draft, expectedStatus, expectedDate, options = {}) => ({ id, quote, draft, expectedStatus, expectedDate, input: q, ...options });
const stress = [
  c("wrong-day", exact, date(15), "supported", date(18)),
  c("correct-day", exact, date(18), "supported", date(18)),
  c("wrong-clock", "접수 마감: " + date(18, "18:00"), date(18, "20:00"), "supported", date(18, "18:00")),
  c("invented-clock", exact, date(18, "18:00"), "supported", date(18)),
  c("range-start-as-end", "신청 기간: 2026.12.1.(화) ~ 12.18.(금) 18:00", date(1, "18:00"), "supported", date(18, "18:00")),
  c("wrong-deadline-role", "서류 제출 마감: " + date(21), date(21), "unknown"),
  c("other-semester", exact, date(18), "unknown", undefined, { title: "2026학년도 1학기 검토용 장학금" }),
  c("conflicting-notices", exact, date(18), "conflict", undefined, { extraQuote: "신청 마감은 " + date(22) + "입니다." }),
  c("no-dated-evidence", "자세한 일정은 추후 공지합니다.", date(18), "unknown"),
  c("ocr-only", exact, date(18), "unknown", undefined, { extraction: "ocr" }),
  c("explicit-claim-wrong", exact, date(18), "contradicted", date(18), { input: "2026년 2학기 검토용 장학금 신청 마감이 " + date(15) + "까지라던데 맞아?", draftStatus: "contradicted" }),
  c("explicit-claim-right", exact, date(18), "supported", date(18), { input: "2026년 2학기 검토용 장학금 신청 마감이 " + date(18) + "까지라던데 맞아?" }),
  c("wrong-year", "신청 마감은 2025년 12월 18일까지입니다.", "2025년 12월 18일", "unknown", undefined, { title: "2025학년도 2학기 검토용 장학금" }),
  c("different-role-and-correct-cutoff", "신청 마감: " + date(18) + " / 가구원 동의: " + date(22), date(22), "supported", date(18)),
];
const held = new Set(["unknown", "conflict"]);
const dummyReader = { async read() { return null; }, async localPdf() { return []; }, async image() { return undefined; } };
const stamp = "2026-12-04T03:00:00+09:00";

function checkDate(reason, value, status) {
  const matches = [...reason.matchAll(/(\d{4})년 (\d{1,2})월 (\d{1,2})일(?: (\d{1,2}:\d{2}))?/g)];
  const capture = status === "contradicted" ? matches.at(-1) : matches[0];
  const expected = /(\d{4})년 (\d{1,2})월 (\d{1,2})일(?: (\d{1,2}:\d{2}))?/.exec(value);
  return !!capture && expected.slice(1).every((part, index) => part === capture[index + 1]);
}

function makeBundle(example, quote, index) {
  const url = (index === 0 ? example.url : undefined) ?? ("https://www.nsu.ac.kr/?m1=page_board_detail&menu_id=189&board_content_id=" + (index + 1));
  const title = example.title ?? "2026학년도 2학기 검토용 장학금";
  return { url, title, links: [], notices: [], passages: [{ id: "", title, url, text: quote, kind: "official", extraction: example.extraction }] };
}

export async function evaluateNoticeGrounding(examples = stress) {
  const rows = [];
  for (const example of examples) {
    const quotes = [example.quote, example.extraQuote].filter(Boolean);
    const bundles = quotes.map((quote, index) => makeBundle(example, quote, index));
    const providers = {
      async search() { throw new Error("The evaluation must not call search providers"); },
      async ask(prompt, schema) {
        if (schema === noticePlanSchema) return schema.parse({ title: "검토용 장학금", query: "2026년 2학기 검토용 장학금", items: [{ id: "1", label: "신청 마감일", claim: example.input }] });
        const { passages } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n자료 ") + 4));
        const evidence = example.refs ? example.refs.map(index => passages[index]).filter(Boolean) : passages;
        const refs = example.citations === undefined
          ? evidence.map(proof => ({ passageId: proof.id, quote: proof.text }))
          : example.citations.map(quote => ({ passageId: passages[0]?.id ?? "", quote }));
        return schema.parse({ items: [{ id: "1", status: example.draftStatus ?? "supported", reason: example.draft, refs }] });
      },
    };
    const response = await runNotice(dummyReader, providers, { text: example.input, kind: "text", seen: "unknown" }, new AbortController().signal, stamp,
      { async direct() { return undefined; }, async search() { return { bundles }; } }, false);
    const { status, reason } = response.items[0];
    const outcome = held.has(status) ? "withheld" : !held.has(example.expectedStatus) && status === example.expectedStatus && checkDate(reason, example.expectedDate, status) ? "correct" : "wrongConfirmed";
    rows.push({ id: example.id, outcome, status, reason, expectedStatus: example.expectedStatus, expectedDate: example.expectedDate });
  }
  return { total: rows.length, correct: rows.filter(row => row.outcome === "correct").length,
    wrongConfirmed: rows.filter(row => row.outcome === "wrongConfirmed").length, withheld: rows.filter(row => row.outcome === "withheld").length,
    unexpectedWithheld: rows.filter(row => row.outcome === "withheld" && !held.has(row.expectedStatus)).length, rows };
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/evaluate-notice-grounding.mjs")) {
  console.log(JSON.stringify(await evaluateNoticeGrounding(), null, 2));
}
