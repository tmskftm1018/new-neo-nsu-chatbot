import type { CampusInfoResult, Evidence } from "./contracts.ts";
import type { Bundle, Passage } from "./documents.ts";
import { academicTerm } from "./academic-notices.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import { noticeLocation } from "./nsu-source.ts";

type RuleField = {
  heading: string;
  pattern: RegExp;
  answer: (match: RegExpMatchArray) => string | undefined;
};

type CampusRule = {
  title: string;
  source: "academic" | "dormitory" | "library";
  academicTopic?: "복학" | "복수전공";
  fields: RuleField[];
};

const creditMinimum = /수강\s*신청(?:은|시에는|시)?\s*(?:반드시\s*|최소\s*)?([1-9]\d?)\s*학점\s*이상(?:\s*\(\s*4\s*학년은?\s*([1-9]\d?)\s*학점\s*\))?\s*신청해야\s*인정/g;
const finalTerm = /마지막\s*학기는\s*신청자에\s*한해\s*잔여\s*학점(?:도|을)\s*수강\s*신청(?:이)?\s*가능(?:합니다|하다|함)?(?=$|[\s.!?·※,])/g;
const returningStudent = /복학생은\s*포[털탈]에서\s*복학\s*신청(?:을)?\s*완료(?:한)?\s*후\s*(?:복수\s*전공\s*)?신청(?:이)?\s*가능(?:합니다|하다|함)?(?=$|[\s.!?·※,])/g;
const restrictedMajors = /복수\s*전공(?:\s*[·ㆍ,/]?\s*부\s*전공)?\s*이수\s*제한\s*학과(?:는\s*|\s*[:：]\s*)([가-힣]+학과(?:\([^)]{1,12}\))?(?:\s*[,，·/]\s*[가-힣]+학과(?:\([^)]{1,12}\))?)*)(?:\s*[은는이가]?\s*(아니[가-힣]*|아닙니다|제외[가-힣]*))?/g;
const dormApplicants = /모집\s*인원\s*\(\s*※?\s*([^()]{1,180})\)/g;
const overdueRule = /대출\s*기간\s*연장\s*(?:\(\s*재대출\s*\))?\s*[:：]?\s*연체\s*도서가\s*없어야/g;
const renewalLimit = /대출\s*기간\s*연장\s*(?:\(\s*재대출\s*\))?\s*[:：]?\s*(?:연체\s*도서가\s*없어야\s*(?:하며\s*[,，]?\s*|[,，]\s*))?이용도가\s*적은\s*도서에\s*한(?:하여|해)\s*([1-9]\d?)\s*회\s*(?:에\s*)?한함/g;

function dormField(heading: string, term: RegExp): RuleField {
  return {
    heading, pattern: dormApplicants,
    answer(match) {
      const decisions = [...new Set(match[1].split(/[/;；]/).flatMap(group => {
        const decision = group.trim().match(/(포함|제외)$/)?.[1];
        return decision && term.test(group) ? [decision] : [];
      }))];
      if (decisions.length !== 1) return undefined;
      return decisions[0] === "포함" ? heading + "은 이 재학생 모집 대상에 포함돼요." :
        heading + "은 이 재학생 모집 대상에서 제외돼요.";
    },
  };
}

export function campusRuleRequest(question: string): CampusRule | undefined {
  const text = question.normalize("NFKC");
  if (/언제|(?:일정|마감|기한|신청\s*기간|모집\s*기간|등록\s*기간)|개인\s*조건|(?:원문|공지사항?)\s*(?:보여|링크)/.test(text)) return undefined;
  if (/복학/.test(text) && /학점/.test(text) && /최소|몇\s*학점|4\s*학년|마지막\s*학기/.test(text) &&
      !/대학원|계절학기|졸업\s*학점|장학|신청\s*방법|최대/.test(text)) {
    const fourth = /4\s*학년/.test(text);
    const last = /마지막\s*학기|잔여\s*학점/.test(text);
    const fields: RuleField[] = [];
    const mainQuestion = text.split(/[.!?]/, 1)[0];
    if ((!fourth && !last) || (!/4\s*학년|마지막\s*학기/.test(mainQuestion) && /최소|몇\s*학점/.test(mainQuestion)) ||
        /기본|일반|4\s*학년\s*기준과/.test(text)) {
      fields.push({ heading: "기본 최소 학점", pattern: creditMinimum, answer: match => "최소 " + match[1] + "학점을 신청해야 해요." });
    }
    if (fourth) fields.push({ heading: "4학년 최소 학점", pattern: creditMinimum,
      answer: match => match[2] ? "4학년은 최소 " + match[2] + "학점을 신청해야 해요." : undefined });
    if (last) fields.push({ heading: "마지막 학기 예외", pattern: finalTerm,
      answer: () => "마지막 학기는 신청자에 한해 남은 학점이 최소 기준보다 적어도 수강신청할 수 있어요." });
    return { title: "복학생 수강신청 최소 학점", source: "academic", academicTopic: "복학", fields };
  }

  if (/복수\s*전공/.test(text) && !/부전공|대학원|성적|서류|신청\s*방법|신청\s*장소/.test(text)) {
    const prerequisite = /복학/.test(text) && /먼저|선행|포[털탈]|절차|전에도|복학\s*신청.*(?:전|후)/.test(text);
    const departments = [...new Set(text.match(/[가-힣]{2,}학과(?=[은는이가을를도]?(?:\s|[.?!,]|$))/g) ?? [])];
    const asksDepartment = /고를|선택|제한|가능|신청(?:할\s*수|이\s*되는지)|복수\s*전공(?:을|이)?\s*(?:할\s*수|돼)/.test(text);
    const fields: RuleField[] = prerequisite ? [{ heading: "복학생 선행 절차", pattern: returningStudent,
      answer: () => "학생포털에서 복학 신청을 완료한 뒤 복수전공을 신청할 수 있어요." }] : [];
    if (asksDepartment) fields.push(...departments.map(heading => ({
      heading, pattern: restrictedMajors, answer: (match: RegExpMatchArray) =>
        !match[2] && match[1].match(/[가-힣]+학과/g)?.includes(heading)
          ? heading + "는 복수전공 이수 제한 학과에 포함돼 신청할 수 없어요." : undefined,
    })));
    if (fields.length) return { title: "복수전공 신청 조건", source: "academic", academicTopic: "복수전공", fields };
  }

  if (/생활관|기숙사|엘림/.test(text) && /재학생\s*모집/.test(text) &&
      !/대학원생|신입생|신청\s*방법|서류|선발\s*기준|입사비/.test(text) &&
      (academicTerm(text) || !/20\d{2}|[12]\s*학기|지난\s*학기|다음\s*학기|이번\s*학기/.test(text))) {
    const fields: RuleField[] = [];
    if (/편입/.test(text)) fields.push(dormField("편입생", /편입생/));
    if (/외국인/.test(text)) fields.push(dormField("외국인 재학생", /외국인\s*(?:학생|재학생)/));
    if (fields.length) return { title: "엘림생활관 재학생 모집 대상", source: "dormitory", fields };
  }

  if (/도서관|도서\s*대출|책/.test(text) && /재\s*대출|대출\s*(?:기간\s*)?연장/.test(text) &&
      !/20\d{2}|당시|변경\s*전|연체료|반납일|신청\s*방법|어떻게|어디서|며칠|몇\s*일|예약/.test(text)) {
    const overdue = /연체/.test(text);
    const count = /몇\s*(?:회|번)|횟수/.test(text);
    const fields: RuleField[] = [];
    if (overdue || !count) fields.push({ heading: "연체 도서가 있는 경우", pattern: overdueRule,
      answer: () => "연체 도서가 있으면 대출기간을 연장할 수 없어요." });
    if (count || !overdue) fields.push({ heading: "연장 횟수", pattern: renewalLimit,
      answer: match => "이용도가 적은 도서에 한해 " + match[1] + "회 연장할 수 있어요." });
    return { title: "도서관 대출기간 연장 기준", source: "library", fields };
  }
  return undefined;
}

type CitablePassage = Passage & { url: string };

function rulePassages(rule: CampusRule, notices: Bundle[], guides: Bundle[]): CitablePassage[] {
  const bundles = rule.source === "library" ? guides.filter(bundle => officialCampusUrl(bundle.url) &&
    new URL(bundle.url).hostname === "nsulib.nsu.ac.kr") : notices;
  return bundles.flatMap(bundle => {
    if (!officialCampusUrl(bundle.url)) return [];
    if (rule.source !== "library" && noticeLocation(bundle.url)?.board.host !== "www.nsu.ac.kr") return [];
    return bundle.passages.filter((row): row is CitablePassage => row.kind === "official" && !row.extraction && !row.fileName &&
      row.url === bundle.url && (!row.publisherUrl || row.publisherUrl === bundle.url));
  });
}

export function answerCampusRule(rule: CampusRule, notices: Bundle[], guides: Bundle[]): {
  sections: CampusInfoResult["sections"]; missing: string[]; conflicts:string[];
} {
  const passages = rulePassages(rule, notices, guides);
  const sections: CampusInfoResult["sections"] = [];
  const missing: string[] = [], conflicts:string[]=[];
  for (const field of rule.fields) {
    const candidates = new Map<string, Evidence>();
    for (const row of passages) {
      for (const match of row.text.matchAll(field.pattern)) {
        const text = field.answer(match);
        if (!text || candidates.has(text)) continue;
        const { title, url, publisherUrl, postedAt, modifiedAt } = row;
        candidates.set(text, { kind: "official", title, url, publisherUrl, postedAt, modifiedAt, quote: match[0] });
      }
    }
    if (candidates.size !== 1) {
      if(candidates.size>1)conflicts.push(field.heading);
      missing.push(field.heading);
      continue;
    }
    const [[text, evidence]] = candidates;
    sections.push({ heading: field.heading, text, evidence: [evidence] });
  }
  return { sections, missing, conflicts };
}
