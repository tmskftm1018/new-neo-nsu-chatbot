import { academicTerm, currentAcademicTerm, moveTerm } from "./academic-notices.ts";
import { agencies, covers } from "./agency-policy.ts";
import type { NsuEntry } from "./nsu-source.ts";
import { planQuestion } from "./question-plan.ts";

const differentTask =
  /근로지|집중근로|근로기관|입금|지급일|지급내역|결과|합격|명단|배정|선발자|출근부|사전교육|오리엔테이션|부정근로|사후관리|신청취소|신청내역|설문|후기|수기공모|정산|상환|반환|환수/;
const compact = (text: string) => text.replace(/\s+/g, "");

// For single-program application questions, do not open historical application
// manuals when a matching current bulletin exists. Preserve undated guides,
// same-term corrections and the full search for comparisons or ambiguous titles.
export function applicationFocus(question: string, checkedAt: string) {
  const { fields, query } = planQuestion(question);
  const plain = compact(query);
  if (
    !fields.includes("신청 방법") ||
    !/신청|접수|지원/.test(plain) ||
    differentTask.test(plain) ||
    /비교|차이|20\d{2}|학기|작년|지난|전년|내년|올해|방학|동계|하계|회차|\d차|이전|과거|역대|서류제출|가구원|동의|학과|교내|교외|연장|정정/.test(
      plain,
    )
  )
    return;
  const topics = [...new Set(agencies.flatMap((a) => a.topics))].filter((t) => covers(t, query));
  if (topics.length !== 1) return;
  const topic = topics[0];
  const current = currentAcademicTerm(Date.parse(checkedAt));
  const next = moveTerm(current, 1);
  const key = (term: typeof current) => term.year + term.semester;
  const narrowTitles = (entries: NsuEntry[]) => {
    const otherStage = (title: string) =>
      /동계|하계|방학/.test(title) ||
      (!/신청|접수|모집|매뉴얼|절차/.test(title) && /선발|비교|현황|결과/.test(title)) ||
      differentTask.test(compact(title));
    const related = (title: string) => covers(topic, title) && !otherStage(title);
    const periods = entries.flatMap(({ title }) => {
      const term = academicTerm(title, true);
      return term && related(title) && /신청|접수|모집/.test(title) && !/동계|하계|방학/.test(title)
        ? [key(term)]
        : [];
    });
    const target = [key(next), key(current)].find((period) => periods.includes(period));
    if (!target) return;
    return ({ title }: NsuEntry) => {
      const term = academicTerm(title, true);
      if (term && key(term) !== target) return false;
      if (otherStage(title) && covers(topic, title)) return false;
      // Preserve body-only hits that may have relevant details under a general title.
      return true;
    };
  };
  // Keep the full scan for mixed questions even if only one aspect was classified.
  const methodOnly =
    fields.length === 1 &&
    !/언제|기간|일정|날짜|시작|마감|기한|몇시|조건|가능|자격|대상|학년|성적|학점|소득|제한|신청할수|누구|누가|서류|준비물|금액|얼마|연락처|문의|자세히|전부|전체|첨부|[Pp][Dd][Ff]/.test(
      plain,
    );
  return { topic, narrowTitles, methodOnly };
}
