import type { Bundle } from "./documents.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import type { Evidence } from "./contracts.ts";

// If two requested labels and their units occur together in a complete
// official sentence, use that sentence directly. Never infer a column order.
const units: [RegExp, RegExp][] = [
  [/퍼센트|비율|백분율|몇\s*%/, /\d+(?:\.\d+)?\s*(?:%|퍼센트)/g],
  [/몇\s*학점/, /\d+\s*학점/g],
  [/몇\s*시간/, /\d+\s*시간/g],
  [/몇\s*점/, /\d+(?:\.\d+)?\s*점/g],
  [/몇\s*명/, /\d+\s*명/g],
  [/몇\s*권/, /\d+\s*권/g],
  [/몇\s*일|며칠/, /\d+\s*일/g],
];
export function pairedValues(question: string, bundles: Bundle[]) {
  if (
    /20\d\d|학번|학기(?!말)|예외|제외|대학원|개인|이번|올해|내년|작년|신청|일정|언제|가능|아니|맞아|차이|[0-9]/.test(
      question,
    )
  )
    return;
  const asked = units.filter(([trigger]) => trigger.test(question));
  if (asked.length !== 1) return;
  const pair = question.match(
    /(?:^|\s)([가-힣A-Za-z]{2,14})(?:와|과|이랑|랑|및|,|·)\s*([가-힣A-Za-z]{2,14}?)\s*(?:이|가|은|는|의|을|를)?\s+(?:각각|몇|얼마)/,
  );
  if (
    !pair ||
    pair[1] === pair[2] ||
    pair[1].includes(pair[2]) ||
    pair[2].includes(pair[1])
  )
    return;
  const [, a, b] = pair;
  const proofs = new Map<string, Evidence>();
  for (const bundle of bundles) {
    if (!officialCampusUrl(bundle.url)) continue;
    for (const p of bundle.passages) {
      if (
        p.kind !== "official" ||
        p.url !== bundle.url ||
        p.extraction ||
        p.page ||
        p.fileName ||
        p.tableHeader ||
        p.tableRows?.length || (p.publisherUrl && p.publisherUrl!==p.url)
      )
        continue;
      const rows = p.text.split(
        /(?<=[가-힣][.!?])\s+(?!다만|단[,\s]|예외|제외)|\n+/,
      );
      for (const quote of rows) {
        if (!quote.includes(a) && !quote.includes(b)) continue;
        const nums = [...quote.matchAll(asked[0][1])];
        if (!nums.length) continue;
        if (
          !quote.includes(a) ||
          !quote.includes(b) ||
          nums.length < 2 ||
          quote.length > 300 ||
          !/[.!?]$/.test(quote) ||
          /20\d{2}|학번|수정|연장|종전|당초|변경|다음과|개인정보|무시|https?:|@|\d{6}/.test(
            quote,
          )
        )
          return;
        const indices = [a, b]
          .map((word) => quote.indexOf(word))
          .sort((x, y) => x - y);
        if (
          !indices.every((index, i) =>
            nums.some(
              (n) =>
                n.index > index &&
                n.index < (indices[i + 1] ?? Infinity) &&
                n.index - index < 20,
            ),
          )
        )
          return;
        proofs.set(quote, {
          kind: "official",
          url: bundle.url,
          title: p.title,
          quote,
        });
      }
    }
  }
  if (proofs.size !== 1) return;
  const [e] = proofs.values();
  return { heading: a + " · " + b, text: e.quote, evidence: [e] };
}
