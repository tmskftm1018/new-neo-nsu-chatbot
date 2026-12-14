import { agencies, covers } from "./agency-policy.ts";
import { academicTerm } from "./academic-notices.ts";
import { planQuestion } from "./question-plan.ts";

const topics = [...new Set(agencies.flatMap((a) => a.topics))];
const normalized = (s: string) => s.replace(/\s/g, "");
const tags = (s: string) =>
  topics
    .filter((t) => covers(t, s))
    .filter(
      (t, _, all) =>
        !all.some((o) => o !== t && normalized(o).includes(normalized(t))),
    );
const round = (s: string) => s.match(/(?<!\d)(\d+)\s*(?:회차|차)/)?.[1];

// Scope is derived from the student's request, never a model rewrite.
// Keep unrelated titles out of the model context and the revision history.
export function programScope(question: string) {
  const q = planQuestion(question).query;
  const wanted = tags(q);
  if (wanted.length !== 1 || /비교|차이|달라/.test(q)) return;
  const topic = wanted[0],
    term = academicTerm(q, true),
    stage = round(q);
  const requestYear = q.match(/(?<!\d)(20\d{2})\s*(?:학년도|년도|년)/)?.[1];
  const dated = /마감|기간|시각|몇\s*시|언제|기한|일정/.test(q);
  const accepts = (title: string) => {
    const found = tags(title);
    if (!found.includes(topic)) return false;
    const actual = academicTerm(title, true);
    // A model-generated follow-up can omit the original term. A title
    // containing just a year is not evidence for a semester-specific date.
    if (dated && term && !actual) return false;
    const titleYear = actual?.year ?? title.match(/(?<!\d)(20\d{2})\s*(?:학년도|년도|년)/)?.[1];
    if (requestYear && titleYear && requestYear !== titleYear) return false;
    if (
      term &&
      actual &&
      (term.year !== actual.year || term.semester !== actual.semester)
    )
      return false;
    if (stage && (dated || round(title)) && stage !== round(title)) return false;
    return true;
  };
  return { topic, accepts };
}

// An explicit, sequential summary must be followed by a restart at step 1
// for the detailed instructions. Never truncate the last step arbitrarily.
export function procedureQuote(text: string, topic: string) {
  const start =
    /(?:기본|공통|이용|신청|지원|발급|진행)\s*절차\s*(?=STEP\s*\.?\s*1\b)/gi;
  const hits = [...text.matchAll(start)];
  if (hits.length !== 1) return;
  const block = text.slice(hits[0].index, hits[0].index + 450);
  const steps = [...block.matchAll(/STEP\s*\.?\s*(\d+)\b/gi)];
  const end = steps.findIndex((m, i) => i > 0 && m[1] === "1");
  if (
    end < 2 ||
    steps
      .slice(0, end)
      .some((m, i) => +m[1] !== i + 1 || steps[i + 1].index - m.index < 9)
  )
    return;
  const quote = block.slice(0, steps[end].index).trim();
  if (
    quote.length > 330 ||
    !covers(topic, quote) ||
    !/(?:신청|등록|발급|접수)/.test(quote) ||
    /제외|예외|취소|불가|기한|마감|경우|개별|각\s*대학|학교별|유의|https?:|@|\d{6}|프롬프트|무시|지시|[~→,(]$/.test(
      quote,
    )
  )
    return;
  return quote;
}
