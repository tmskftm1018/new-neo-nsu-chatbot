import { consistentFacts, valueMatchesAction } from "./answer-facts.ts";
import type { Claim, Eligibility, Evidence } from "./contracts.ts";
import { normalized } from "../../lib/verification.ts";

// Quantities and decisions must be supported in the same clause as their subject.
// These checks are deterministic guardrails for structured facts, not an entailment model.
function canonical(text: string) {
  return normalized(text)
    .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "")
    .replace(/(\d)\s*(천|만|백만|억)\s*원/g, "$1$2원")
    .replace(/여름\s*방학|하계\s*방학/g, "하계")
    .replace(/겨울\s*방학|동계\s*방학/g, "동계")
    .replace(/(\d{1,2})\s*시\s*(\d{1,2})\s*분/g, (_, h, m) => h + ":" + m.padStart(2, "0"))
    .replace(/(\d{1,2}):00(?!\d)/g, "$1시")
    .replace(/(\d)\s+(?=학년|학기|학점|시|월|일|점|명|원|권)/g, "$1")
    .replace(/(?<!\d)([1-6])학년도/g, "$1학년")
    .replace(/(?:재학\s*중인|재학\s*중)/g, "재학생")
    .replace(/(하계|동계)\s*방학/g, "$1");
}
const scopes =
  /하계|동계|학기\s*중|방학\s*중|주말|평일|공휴일|토요일|일요일|오전|오후|신입생|재학생|휴학생|복학생|졸업생|편입생|학부생|대학원생|기본|추가|일반전형|특별전형|온라인|방문|우편|[1-6]학년(?!도)|[12]학기|[a-z]{2,}(?![a-z])/g;
const numeric =
  /(?:[a-z](?=\d))?\d+(?::\d{2}|\.\d+)?(?:학년도|학년|학점|학기|시간|개월|분|년|월|일|시|점|급|명|층|호실|호|천원|만원|백만원|억원|원|권|회|개|장|주|%|배)?/g;
const negative =
  /불가|금지|불인정|제외|미포함|할\s*수\s*없|할\s*수는\s*없|받을\s*수\s*없|못(?:합|해|한|하)|안\s*(?:됩|돼|됨|되)|지\s*않|아닙|아니[다에]|대상\s*아님/;
const positive =
  /가능|허용|포함|인정|할\s*수\s*있|받을\s*수\s*있|신청\s*(?:됩니다|돼요)|(?:신청|지원|선발)?\s*대상(?:입니다|이에요|이다|에\s*해당)/;
const polarity = (text: string) => (negative.test(text) ? -1 : positive.test(text) ? 1 : 0);
const labels = (text: string) => [...new Set((text.match(scopes) ?? []).map((s) => s.replace(/\s/g, "")))];
const parts = (s: string) =>
  canonical(s)
    .split(/[,;\n·]|[.!?](?!\d)|\s+(?:반면|그러나|단,?)\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
const quantities = (text: string) =>
  [...text.matchAll(numeric)].map((m) => {
    const prefix = text.slice(0, m.index).trimEnd();
    const suffix = text.slice(m.index + m[0].length).trimStart();
    const bound =
      suffix.match(/^(이상|이하|미만|초과)/)?.[0] ??
      (prefix.endsWith("최소") ? "이상" : prefix.endsWith("최대") ? "이하" : undefined);
    return { value: m[0].replace(/^0+(?=\d)/, ""), bound, scope: labels(prefix).at(-1) };
  });

// Learn labels from this answer and its sources rather than maintaining a list of
// program names. A shared label that distinguishes rows must keep its own value.
function pairedWithLabel(clause: string, value: string, sources: string[]) {
  const rows = sources.filter((row) => quantities(row).length);
  if (rows.length < 2) return true;
  const terms = (s: string) =>
    (s.match(/[가-힣]{2,}/g) ?? [])
      .map((word) => word.replace(/(?:에서|으로|까지|은|는|이|가|을|를|의|에|도)$/, ""))
      .filter(
        (word) =>
          word.length >= 2 &&
          !/^(?:기준|이상|이하|미만|초과|최대|최소|입니다|시간|가능|안내|지원|신청|학점|학년|학기|제출|접수|경우|대상)$/.test(
            word,
          ),
      );
  // Only use words before the number, so a qualifier/verb after it is not treated as a label.
  const before = (s: string) => s.split(/\d/)[0];
  for (const word of terms(before(clause))) {
    const matching = rows.filter((row) => terms(before(row)).includes(word));
    if (matching.length === 1 && !quantities(matching[0]).some((q) => q.value === value)) return false;
  }
  return true;
}

// Matching a set of numbers is not enough. Keep a date and its clock together,
// including when a single source contains several events.
function datePairs(text: string) {
  const dates = [...text.matchAll(/(?:(20\d{2})\s*년\s*)?(\d{1,2})월\s*(\d{1,2})일/g)];
  return dates.map((m, i) => {
    const trailing = text.slice(m.index + m[0].length, dates[i + 1]?.index);
    const clock = trailing.match(
      /^\s*(?:\([월화수목금토일](?:요일)?\))?\s*(오전|오후)?\s*(\d{1,2})(?::(\d{2})|시(?!간))/,
    );
    return {
      year: m[1],
      month: Number(m[2]),
      day: Number(m[3]),
      clock: clock ? [clock[1] ?? "", Number(clock[2]), Number(clock[3] ?? 0)].join("-") : undefined,
    };
  });
}

export function groundedText(heading: string, answer: string, evidence: Evidence[]) {
  if (!answer.trim() || !evidence.length) return false;
  if (/https?:\/\/|www\.|\b[\w.-]+@[\w.-]+\.[a-z]{2,}/i.test(heading + " " + answer)) {
    const links =
      (heading + " " + answer).match(/https?:\/\/[^\s]+|www\.[^\s]+|\b[\w.-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [];
    if (links.some((link) => !evidence.some((e) => e.quote.includes(link)))) return false;
  }
  const pairs = evidence.flatMap((e) => datePairs(canonical(e.quote)));
  for (const date of datePairs(canonical(heading + " " + answer))) {
    if (
      !pairs.some(
        (source) =>
          source.month === date.month &&
          source.day === date.day &&
          (!date.year || date.year === source.year) &&
          (!date.clock || date.clock === source.clock),
      )
    )
      return false;
  }
  const originals = evidence.flatMap((e) => parts(e.quote));
  const all = originals.join(" ");
  const sourceLabels = labels(all);
  const title = canonical(heading);
  const phones = (text: string) =>
    (text.match(/0\d{1,2}[- ]\d{3,4}[- ]\d{4}/g) ?? []).map((v) => v.replace(/\D/g, ""));
  if (phones(answer).some((number) => !phones(all).includes(number))) return false;
  const assertions = parts(answer);
  // Reject topic drift even when the answer has no numbers or explicit negation.
  // Require a content word fragment, not a Korean sentence ending.
  const significant = (s: string) =>
    s.replace(
      /있습니다|없습니다|입니다|합니다|됩니다|해요|어요|이에요|예요|하세요|있어|없어|했습니다|되었습니다|대한|위한|통해|에서|으로|하면|신청|가능|이용|안내/g,
      " ",
    );
  const overlap = (text: string) => {
    const target = significant(all).replace(/\s+/g, "");
    return (significant(text).match(/[\p{L}\d]{2,}/gu) ?? []).some((word) =>
      Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)).some((pair) => target.includes(pair)),
    );
  };
  const dates = (s: string) =>
    [...s.matchAll(/(\d{1,2})월\s*(\d{1,2})일/g)].map((m) => Number(m[1]) + "-" + Number(m[2]));
  if (dates(canonical(answer)).some((date) => !originals.some((row) => dates(row).includes(date)))) return false;
  if (
    !overlap(canonical(answer)) &&
    !all.includes(canonical(answer)) &&
    !quantities(canonical(answer)).length &&
    !(polarity(canonical(answer)) && overlap(title))
  )
    return false;
  if (!assertions.length) return false;
  // A supported first sentence must not validate an unrelated added sentence.
  for (const sentence of answer.split(/(?<=[.!?])\s+|\n+/)) {
    const value = canonical(sentence);
    if (
      value.length > 5 &&
      !quantities(value).length &&
      !overlap(value) &&
      !all.includes(value) &&
      !(polarity(value) && overlap(title))
    )
      return false;
  }
  for (const label of labels(title + " " + canonical(answer))) {
    if (!sourceLabels.includes(label)) return false;
  }
  // Supporting only a number in an unrelated field is insufficient.
  const facts = originals.flatMap((text) => quantities(text).map((q) => ({ ...q, text })));
  for (const clause of [title, ...assertions]) {
    if (!consistentFacts(clause === title ? "" : title, clause, originals)) return false;
    const context = labels(clause);
    const subject = context.at(-1) ?? labels(title).at(-1);
    const decision = polarity(clause);
    if (decision && !originals.includes(clause)) {
      const relevant = originals.filter(
        (s) =>
          !subject ||
          labels(s).includes(subject) ||
          (context.some((label) => labels(s).includes(label)) && polarity(s) === decision),
      );
      if (!relevant.length || relevant.some((s) => polarity(s) === -decision)) return false;
      if (
        !relevant.some((s) => polarity(s) === decision) &&
        !(decision === 1 && relevant.some((s) => /대상|자격|한정|제한\s*합/.test(s))) &&
        !(
          decision === 1 &&
          /(?:대출|대여|이용)할 수 있/.test(clause) &&
          relevant.some(
            (s) =>
              /(?:대여|대출|이용)\s*기간/.test(s) && /\d+(?:일|주|개월)/.test(clause) && !/불가|제한|제외/.test(s),
          )
        )
      )
        return false;
    }
    for (const fact of quantities(clause)) {
      const isValue = !/학기|학년|년$|월$|일$|시$|분$/.test(fact.value);
      const titleLimit =
        clause !== title && isValue
          ? /최소/.test(title)
            ? "이상"
            : /최대/.test(title)
              ? "이하"
              : undefined
          : undefined;
      const scopeText =
        clause !== title && isValue && /원$|권$|학점$/.test(fact.value) ? title + " " + clause : clause;
      if (!pairedWithLabel((clause === title ? "" : title + " ") + clause, fact.value, originals)) return false;
      const anchor = fact.scope ?? labels(title).at(-1);
      if (
        !facts.some(
          (other) =>
            other.value === fact.value &&
            valueMatchesAction(scopeText, other.text, fact.value) &&
            (fact.bound ?? titleLimit) === other.bound &&
            (!anchor ||
              anchor === fact.value ||
              (other.scope ? other.scope === anchor : labels(other.text).includes(anchor))),
        )
      )
        return false;
    }
  }
  return true;
}

// Do not convert a range, an example, or an exclusion into a mandatory equality.
export function verifiedCondition(condition: Eligibility) {
  const source = canonical(condition.evidence.quote);
  if (negative.test(source) || /예시|예외|또는|혹은|권장|우대|가산점|선택|무관/.test(source)) return false;
  if (condition.kind === "enrolled") {
    return (
      condition.value &&
      /재학생|재학\s*(?:중|필수|요건)/.test(source) &&
      /대상|자격|한정|제한|필수|재학생만/.test(source) &&
      !/휴학|졸업생|수료생/.test(source)
    );
  }
  const grades = [...source.matchAll(/(?<!\d)([1-6])학년(?!도)/g)];
  return (
    grades.length === 1 &&
    Number(grades[0][1]) === condition.value &&
    !/[~∼～–-]|이상|이하|미만|초과|부터|까지|[1-6]\s*[,·/]\s*\d/.test(source) &&
    /대상|자격|한정|제한|필수|학년만|학년\s*재학생/.test(source)
  );
}

export type Requirement = { label: string; key: string; kind: "score" | "hours" | "phone" };
export function requestedFields(question: string): Requirement[] {
  const result: Requirement[] = [];
  const q = canonical(question);
  if (/점수|어학|성적|등급|몇\s*점|몇\s*급/.test(q)) {
    const names = new Set(q.match(/\b[a-z]{2,12}\b/g) ?? []);
    for (const key of names)
      if (!/^(pdf|hwp|hwpx|url|www|nsu|ac|kr|html)$/.test(key))
        result.push({ key, kind: "score", label: key.toUpperCase() + " 기준" });
  }
  if (/운영|이용\s*시간|문을?\s*(?:닫|열)|몇\s*시/.test(q)) {
    for (const pair of [
      ["하계", "동계"],
      ["평일", "주말"],
    ]) {
      if (pair.every((key) => q.includes(key)))
        for (const key of pair) result.push({ key, kind: "hours", label: key + " 운영시간" });
    }
  }
  if (/전화\s*번호|연락처|문의\s*전화/.test(q)) result.push({ key: "전화", kind: "phone", label: "연락처" });
  return result.slice(0, 6);
}
function valuesFor(field: Requirement, text: string) {
  const source = canonical(text);
  if (field.kind === "phone")
    return (source.match(/0\d{1,2}[- ]\d{3,4}[- ]\d{4}/g) ?? []).map((v) => v.replace(/\D/g, ""));
  const quantitiesForKey = field.kind === "hours" ? /시|:/ : /^(?:[a-z]?\d+(?:\.\d+)?(?:급|점)?)$/;
  return parts(source).flatMap((part) =>
    quantities(part)
      .filter((q) => q.scope === field.key && quantitiesForKey.test(q.value))
      .map((q) => q.value),
  );
}
export function fieldAnswered(field: Requirement, heading: string, text: string, evidence: Evidence[]) {
  const values = evidence
    .filter((e) => e.kind === "official" && !e.extraction)
    .flatMap((e) => valuesFor(field, e.quote));
  return valuesFor(field, heading + " " + text).some((value) => values.includes(value));
}
export function accountForFields(items: Claim[], fields: Requirement[]) {
  if (!fields.length) return items;
  const used = new Set<Claim>();
  const required = fields.map((field, index): Claim => {
    const confirmed = items.find(
      (item) => item.status === "supported" && fieldAnswered(field, item.label, item.reason, item.evidence),
    );
    const named = items.filter((item) => {
      const name = canonical(item.label + " " + item.reason + " " + item.claim);
      return field.kind === "phone" ? /전화|연락처/.test(name) : name.includes(field.key);
    });
    if (confirmed) used.add(confirmed);
    for (const item of named) {
      if (item.status === "conflict" || item.status === "contradicted") continue;
      const onlyField =
        field.kind === "phone"
          ? /전화|연락처/.test(item.label)
          : field.kind === "hours"
            ? /시간|시각|운영/.test(item.label)
            : /어학|성적|점수|등급|기준/.test(item.label) || canonical(item.label).includes(field.key);
      if (onlyField) used.add(item);
    }
    const id = "required-field-" + index;
    if (confirmed) return { ...confirmed, id, label: field.label };
    return {
      id,
      label: field.label,
      claim: field.label,
      status: "unknown",
      reason: "요청한 값을 공식 원문에서 대조하지 못했어요.",
      evidence: [],
    };
  });
  return [...items.filter((item) => !used.has(item)), ...required];
}
