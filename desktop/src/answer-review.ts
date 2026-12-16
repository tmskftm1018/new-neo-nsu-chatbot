import { noticeScopeGuard } from "./notice-scope.ts";
import { labelledSections } from "./application-brief.ts";
import { sourceOf } from "./context-chunks.ts";
import type { Evidence, CampusInfoResult, EvidenceRef } from "./contracts.ts";
import { checkRef, type Passage } from "./documents.ts";
import { academicTerm } from "./academic-notices.ts";
import { groundedText } from "./evidence-checks.ts";
import { normalized } from "../../lib/verification.ts";
import { planQuestion, hasAspect } from "./question-plan.ts";

type Section = CampusInfoResult["sections"][number];
export function sameTerm(question: string, proof: Pick<Evidence, "title" | "quote">) {
  const wanted = academicTerm(question, true);
  if (!wanted) return true;
  return [proof.title, proof.quote].every((text) => {
    const term = academicTerm(text, true);
    return !term || (term.year === wanted.year && term.semester === wanted.semester);
  });
}
export function uniqueProofs(values: Evidence[]) {
  return [
    ...new Map(
      values.map((e) => [
        JSON.stringify([e.url, e.publisherUrl, e.fileName, e.page, e.locator, e.tableRow, normalized(e.quote)]),
        e,
      ]),
    ).values(),
  ];
}
export function checkedRefs(refs: EvidenceRef[], passages: Map<string, Passage>, question: string) {
  const guard=noticeScopeGuard(question);
  return uniqueProofs(
    refs.flatMap((ref) => {
      const e = checkRef(ref, passages);
      if(e?.kind==="official"&&e.fileName&&guard.year&&
        [...e.fileName.matchAll(/(?<!\d)20\d\d(?=\s*(?:학년도|년|[-_]))/g)].some(m=>m[0]!==guard.year))return [];
      if (!e || (e.kind === "official" && (!sameTerm(question, e) || !guard.validTitle(e.title) ||
        !guard.validQuote(e.quote)))) return [];
      // A translation is model output, not an additional source of facts.
      if (/[가-힣]/.test(e.quote)) e.translation = undefined;
      return [e];
    }),
  );
}

// Compare only unambiguous one-value statements with the same label and
// subject in the same publication. Revision timelines have their own resolver.
const single =
  /^([가-힣A-Za-z0-9 ]{0,36}?(?:참가비|수강료|이용료|등록비|신청비|보증금|대출 기간|대여 기간|대출 한도|최소 학점|최대 학점|신청 마감|접수 마감|신청 대상|지원 대상))(?:은|는|이|가)?\s*[:：]?\s*(무료|유료|(?:재학생|휴학생|신입생|복학생|졸업생)(?:만)?|(?:20\d{2}년\s*)?\d{1,2}월\s*\d{1,2}일(?:\s*\d{1,2}(?::\d{2}|시))?|\d[\d,]*\s*(?:만\s*원|천\s*원|원|학점|일|주|권))(?:입니다|이다|이에요|예요|까지)?[.!。]?$/;
function facts(text: string) {
  return text.split(/(?<=[.!。])\s+|[\n•■]/).flatMap((s) => {
    const quote = s.trim();
    const m = single.exec(quote);
    if (!m || /변경|정정|연장|기존|종전|이전|예시/.test(m[1])) return [];
    const value = m[2]
      .replace(/[\s,]/g, "")
      .replace(/^(\d+)(만|천)원$/, (_, n, u) => Number(n) * (u === "만" ? 10000 : 1000) + "원");
    return [{ key: m[1].replace(/\s/g, ""), value, quote }];
  });
}
export function conflictingProofs(proofs: Evidence[], passages: Map<string, Passage>) {
  for (const proof of proofs) {
    if (proof.kind !== "official" || proof.extraction) continue;
    const targets = facts(proof.quote);
    if (!targets.length) continue;
    const origin = proof.publisherUrl ?? proof.url;
    if (!origin) continue;
    for (const row of passages.values()) {
      const sameDocument = (row.publisherUrl ?? row.url) === origin;
      const sameEdition = academicTerm(proof.title, true) && row.title.length >= 12;
      if (
        row.kind !== "official" ||
        row.extraction ||
        (!sameDocument && !sameEdition) ||
        row.title !== proof.title ||
        row.tableHeader ||
        !sameTerm(proof.title, { title: row.title, quote: row.text })
      )
        continue;
      for (const other of facts(row.text)) {
        if (!targets.some((t) => t.key === other.key && t.value !== other.value)) continue;
        const checked = checkRef({ passageId: row.id, quote: other.quote, translation: "" }, passages);
        if (checked) return uniqueProofs([proof, checked]);
      }
    }
  }
  return [];
}

// A whole row can contain two valid prices or deadlines. When one column
// is explicitly named, reject a neighbouring cell's number or exact value.
function columnContext(heading: string, part: string, proof: Evidence): string | undefined {
  const grid = proof.tableRow;
  if (!grid) return proof.quote;
  const compact = (v:string) => normalized(v).replace(/[\s,]/g,"");
  const claim = compact(heading + " " + part);
  const named = grid.columns.flatMap((column,i) => {
    const last = compact(column.split(" / ").at(-1) ?? "");
    return last.length >= 2 && !/^\d+열$/.test(last) && claim.includes(last) ? [i] : [];
  });
  if (named.length !== 1) return proof.quote;
  const index = named[0];
  const value = compact(grid.cells[index] ?? "");
  if (!value) return;
  const answer = compact(part);
  const numbers = (s:string): string[] => s.match(/\d+(?:\.\d+)?/g) ?? [];
  const allowed = numbers(value);
  const consistent = grid.cells.every((cell,i) => {
    if (i === index || !cell || (i === 0 && /^(구분|종류|분류|항목|대상|학년|학과명)$/.test(grid.columns[0]))) return true;
    const other = compact(cell);
    if (other.length >= 2 && answer.includes(other) && !value.includes(other)) return false;
    return numbers(other).every(n => !numbers(answer).includes(n) || allowed.includes(n));
  });
  if (!consistent) return;
  // Use the verified header as comparison context only for an intact
  // row. Never add it to the quotation stored or displayed to the reader.
  const whole = grid.cells.filter(Boolean).join(" ");
  if (proof.quote !== whole || grid.merged || index === 0) return proof.quote;
  return grid.columns[index] + " " + whole;
}

// Multi-sentence responses cannot borrow a number from one quote and
// permission, subject or method from another. Preserve complete sentences
// only when they stand on their own. Never drop an exception or comparison.
export function reviewText(heading: string, text: string, proofs: Evidence[], partial = false) {
  const parts = text
    .trim()
    .split(/(?<=[.!?。])\s+|\n+/)
    .filter(Boolean);
  const kept: string[] = [];
  const used: Evidence[] = [];
  const comparisons: Evidence[] = [];
  for (const part of parts) {
    const proof = proofs.find(p => {
      const quote = columnContext(heading,part,p);
      if (!quote) return false;
      const context = quote === p.quote ? p : {...p,quote};
      if (!groundedText(heading,part,[context])) return false;
      comparisons.push(context);
      return true;
    });
    if (!proof) {
      if (
        !partial ||
        /다만|그러나|단[, ]|예외|제외|한정|대신|불가|제한|미만|초과|아니|않|경우|조건|반면|정정|변경|연장/.test(
          text,
        )
      )
        return;
      continue;
    }
    kept.push(part);
    used.push(proof);
  }
  if (!kept.length || (kept.length !== parts.length && kept.some((part, i) => part !== parts[i]))) return;
  const evidence = uniqueProofs(used);
  const answer = kept.join(" ");
  if (!groundedText(heading, answer, uniqueProofs(comparisons))) return;
  return { section: { heading, text: answer, evidence }, trimmed: parts.length - kept.length };
}

// Fill explicit omissions only from the same verified page. Never pair the
// price of one programme with the requirements of another one.
export function completeLabelled(question: string, sections: Section[], passages: Map<string, Passage>) {
  const missing = orderAndCheck(question, sections, false).missing;
  if (!missing.length || !sections.length || /비교|차이|예외|제외|경우|나도|학년(?!도)|개인/.test(question))
    return [];
  const origins = new Set(sections.flatMap((s) => s.evidence.map((e) => e.url)));
  const [url] = origins;
  if (!url || origins.size !== 1) return [];
  const rows = [...passages.values()].filter((p) => p.url === url && p.kind === "official" && !p.extraction);
  if (
    rows.length !== 1 ||
    rows[0].page ||
    rows[0].tableHeader ||
    sourceOf.has(rows[0]) ||
    /다만|제외|예외|정정|기존|변경|유의사항/.test(rows[0].text)
  )
    return [];
  const row = rows[0];
  if (
    !question
      .replace(/\s/g, "")
      .split(/[?,.]/)
      .some((q) =>
        (row.title.match(/[가-힣A-Za-z]{2,}/g) ?? []).some(
          (t) =>
            !/^(?:안내|모집|공지|학교|신청|자료|정보|남서울대학교|학사|행사|관련|일반|프로그램)$/.test(t) &&
            q.includes(t),
        ),
      )
  )
    return [];
  const excerpt = labelledSections([{ ...row, quote: row.text }], missing);
  return excerpt.flatMap((section) => {
    if (section.evidence.length !== 1 || section.text.length > 120) return [];
    const quote = section.evidence[0].quote;
    if (!hasAspect(section.heading, { kind: "official", text: quote })) return [];
    const proof = checkRef({ passageId: row.id, quote, translation: "" }, passages);
    if (!proof || conflictingProofs([proof], passages).length) return [];
    return [{ heading: section.heading + " · 원문", text: quote, evidence: [proof] }];
  });
}

export function orderAndCheck(question: string, sections: Section[], sort: boolean) {
  const asked = planQuestion(question).fields;
  const seen = new Set<string>();
  const matches = (section: Section, key: string) =>
    hasAspect(key, { kind: "official", text: section.heading + " " + section.text }) &&
    section.evidence.some((e) => hasAspect(key, { ...e, text: e.quote }));
  const unique = sections.filter((row) => {
    const key = normalized(row.heading + " " + row.text);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const priority = (section: Section) => {
    const p = asked.findIndex((k) => matches(section, k));
    return p < 0 ? asked.length : p;
  };
  if (sort && asked.length > 1) unique.sort((a, b) => priority(a) - priority(b));
  const missing = asked.length < 2 ? [] : asked.filter((key) => !unique.some((row) => matches(row, key)));
  return { sections: unique, missing };
}

// Convert the model's request into a fixed, non-sensitive clarification.
export function clarification(text: string) {
  if (!text || /학번|비밀번호|연락처|이메일|성명|이름|전화|주소|계좌|https?:|@/.test(text)) return;
  if (/학과|학부|전공/.test(text)) return "어느 학과 기준으로 확인할까요?";
  if (/입학\s*(?:연도|년도|시기)|몇\s*년.*입학/.test(text)) return "몇 년도에 입학하셨나요?";
  if (/학기/.test(text)) return "어느 학년도와 학기를 확인할까요?";
  if (/학년도|모집연도/.test(text)) return "어느 학년도 기준으로 확인할까요?";
}
