import type { SemanticSearch } from "./semantic-search.ts";
import type { ResearchStats } from "./contracts.ts";
import type { Bundle } from "./documents.ts";
import { missingAspects, planQuestion } from "./question-plan.ts";

const cues = new Map<string, RegExp>([
  ["이용 기간", /대출|대여|이용규정|보관|사용기간|반납/],
  ["연장 방법", /재대출|연장|갱신|이용방법|대출규정/],
  ["신청 기간", /마감|신청기간|접수기간|모집기간|연장|일정/],
  ["신청 방법", /절차|신청방법|접수방법|포털|포탈|온라인|신청서/],
  ["제출 서류", /서류|양식|서식|구비|준비물|증명서|신청서|첨부/],
  ["신청 대상", /대상|자격|지원조건|모집요강|선발기준/],
  ["운영 시간", /시간|이용안내|개방|휴관|개관|운영안내/],
  ["금액", /비용|지원금|금액|무료|수수료|요금|등록금|참가비|수강료/],
  ["인원", /정원|인원|모집|선발|회차별/],
  ["행사 일시", /행사일|개최일|일시|일정|시간/],
  ["위치", /위치|장소|약도|오시는길|지도|찾아오시는길/],
  ["연락처", /연락|문의|전화|직원|조직|담당|행정실|사무실/],
  ["예외", /예외|유의|주의|제한|면제|제외/],
]);
export function gapScore(text: string, gaps: string[]) {
  const plain = text.replace(/\s/g, "");
  return gaps.reduce((n, f) => n + Number(cues.get(f)?.test(plain) ?? false), 0);
}

// One shared budget for both notice and guide discovery. No model-generated
// search string or private excerpt is stored in the audit trail.
export function investigation(stats: ResearchStats, semantic?: SemanticSearch) {
  const attempted = new Set<string>();
  return {
    semantic,
    stats,
    reserve(source: "학교 안내" | "공지", gaps: string[]) {
      const key = source + "|" + gaps.join(",");
      if (attempted.has(key) || attempted.size >= 3) return false;
      attempted.add(key);
      const reason = gaps.length ? gaps.join(" · ") : "원문 부족";
      stats.stage = reason + " 관련 자료를 더 찾고 있어요";
      (stats.extraSearches ??= []).push(source + " · " + reason);
      return true;
    },
  };
}
export type Investigation = ReturnType<typeof investigation>;

export function gapsFor(question: string, bundles: Bundle[]) {
  return missingAspects(
    question,
    bundles.flatMap((b) => b.passages),
  );
}

// Re-query only with an existing public topic, never the raw question or
// an extracted phone number. A second pass still needs a matching title.
export function alternateTopic(query: string, keyword: string | undefined, titles: string[], gaps: string[]) {
  const publicTitles = titles.map((t) => t.replace(/\s/g, "").toLowerCase());
  const known = (term: string) => publicTitles.some((t) => t.includes(term.toLowerCase()));
  const allowed = (t: string) =>
    /^[가-힣a-zA-Z]{2,20}$/.test(t) &&
    known(t) &&
    !/^(신청|접수|마감|지원|공지|안내|모집|제출|어디|알려|방법|대상|서류|연락|문의|학기|담당|비용|기간|절차|관련|자격|언제|학생|내용)$/.test(
      t,
    );
  const narrow = [...planQuestion(query).topics, ...(keyword?.split(/\s+/) ?? [])].find(
    (t) => t !== keyword && allowed(t),
  );
  if (narrow) return { term: narrow, subject: narrow };
  if (keyword && allowed(keyword) && gaps.length) return { term: keyword + " " + gaps[0], subject: keyword };
}
