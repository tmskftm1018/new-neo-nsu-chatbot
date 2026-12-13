import type { HistoryItem, NoticeInput } from "./contracts.ts";
import { relatedDepartments } from "./nsu-departments.ts";
import { planQuestion } from "./question-plan.ts";

const subject =
  /군\s*복학|일반\s*복학|복학|휴학(?!생)|재입학|수강\s*(?:신청|철회|정정)|등록금|졸업\s*(?:논문|작품|요건|시험|학점)|조기\s*졸업|졸업|국가\s*(?:근로(?:장학금)?|장학금)|장학금|생활관|기숙사|도서관|복수\s*전공|부전공|전과(?!목)|편입학|정시|수시|대학원|교환학생|통학버스|학생지원센터|학사일정|성적증명서|교육과정|[가-힣]{2,12}(?:장학금|프로그램|지원사업|센터|사무실|학술제|공모전)/g;
const period =
  /(?:20\d{2}\s*[-.]\s*[12](?!\d)(?:\s*학기)?|(?:20\d{2}\s*(?:학년도|년도|년)?|지난|다음|이번|직전|올해|내년|작년)\s*(?:(?:[12]\s*)?학기|동계|하계|겨울\s*방학|여름\s*방학)|20\d{2}\s*(?:학년도|년도?)|[12]\s*학기|동계|하계|겨울\s*방학|여름\s*방학)/;
const revision = /연장|정정|변경|수정|추가\s*모집/;
const grade = /(?<!\d)[1-6]\s*학년/;
const enrollment = /재학생|휴학생|복학 예정/;
const cohort = /(?:20\d{2}\s*(?:년도?|학년도)?\s*입학|(?:20)?\d{2}\s*학번)/;
const personal =
  /https?:|@|\d{6,}|01\d[- ]?\d{3,4}[- ]?\d{4}|학번\s*[:=]|주민번호|비밀번호|내\s*(?:성적|평점|상담|대출|합격)/;
export function canContinue(input: NoticeInput) {
  return (
    input.kind === "text" &&
    !input.verify &&
    !input.attachment &&
    input.text.length <= 240 &&
    !personal.test(input.text)
  );
}
function topics(text: string) {
  return [...new Set((planQuestion(text).query.match(subject) ?? []).map((key) => key.replace(/\s/g, "")))];
}
// Unlisted names are safe to carry only if the user wrote them and a cited
// official title also contains them. Do not derive new names from the title.
function priorTopics(prior: string, item?: HistoryItem) {
  const known = topics(prior);
  if (known.length || !item) return known;
  const r = item.result;
  const refs =
    r.kind === "notice"
      ? [...(r.schedule?.evidence ?? []), ...r.items.flatMap((c) => c.evidence)]
      : r.sections.flatMap((c) => c.evidence);
  const titles = refs.filter((e) => e.kind === "official").map((e) => e.title.replace(/\s/g, ""));
  const names = (
    prior
      .replace(cohort, "")
      .replace(period, "")
      .match(/[가-힣A-Za-z]{3,}/g) ?? []
  )
    .map((t) => t.replace(/(?:은|는|이|가|을|를|에서|으로)$/, ""))
    .filter(
      (t) =>
        t.length >= 3 &&
        !/^(?:남서울|대학교|학년도|신청|모집|접수|제출|마감|세부|안내|공지|대상|운영|관련|대학생|재학생|휴학생|담당자)/.test(
          t,
        ) &&
        !relatedDepartments(t).length &&
        titles.some((title) => title.includes(t)),
    );
  return [...new Set(names)];
}
const fragment =
  /^(?:그럼|그러면|그리고|혹시|그건|거긴|거기|그거|이건|또|근데|그|추가로)?\s*(?:(?:필요한|제출할|신청|지원|접수|제출|관련|구비|어떤|원래|바뀐|최종|신청할|다른|들어가는|지금|이번|다음|내|우리)\s*)*(?:운영\s*시간|이용\s*시간|서류|기간|시간|시각|언제|어디|대상|자격|요건|조건|방법|전화|문의|연락처|위치|준비물|절차|기한|금액|얼마|비용|링크|마감|시작|종료|몇|어떻게|예외|제한|재학생|휴학생|신입생|복학생|편입생|신청|가능|홈페이지|주말|평일|방학|취소|변경|[1-6]학년|자세히|더\s*알려)/;

// Only inherit a small set of terms supplied by the user. Never put an old
// model answer, citation, attachment, or private notice in a new prompt.
export function resolveTurn(text: string, previous?: HistoryItem) {
  const plain = planQuestion(text).query;
  const prior = previous?.turn?.resolved;
  if (!prior || personal.test(plain) || plain.length > 160) return { resolved: plain };
  const old = priorTopics(prior, previous);
  const current = topics(plain);
  const different = current.some(
    (key) => !old.includes(key) && !(key.endsWith("복학") && old.some((k) => k.endsWith("복학"))),
  );
  const dept = relatedDepartments(plain);
  const shortAnswer = plain
    .replace(cohort, "")
    .replace(period, "")
    .replace(/^(그럼|그러면|그리고)\s*/, "")
    .trim();
  const clarification =
    (dept.length || cohort.test(plain) || period.test(plain)) &&
    (/^(?:은|는|도|요|이야|입니다|인데)?[.?!]?$/.test(shortAnswer) ||
      (dept.length && shortAnswer.length < 7) ||
      /^(?:[가-힣A-Za-z]+(?:학과|학부|전공))(?:야|요|인데|입니다|는|은)?[.?]?$/.test(shortAnswer));
  const oldDept = relatedDepartments(prior);
  if (
    different ||
    !(
      clarification ||
      fragment.test(shortAnswer) ||
      (current.length && /같아|동일|그럼|그러면|도\s*(?:돼|가능)/.test(plain))
    )
  )
    return { resolved: plain };
  if (old.length > 2 || (!old.length && !oldDept.length)) return { resolved: plain };
  const oldPeriod = prior.replace(cohort, "").match(period)?.[0];
  const newPeriod = plain.replace(cohort, "").match(period)?.[0];
  const department = oldDept.length === 1 ? oldDept[0] : undefined;
  const deptName =
    department &&
    (department.slice(1).find((name) => prior.includes(name)) ?? prior.match(/컴소학?과/)?.[0] ?? department[1]);
  const context = [
    !newPeriod
      ? oldPeriod
      : /^(?:[12]\s*학기|동계|하계|겨울|여름)/.test(newPeriod)
        ? oldPeriod?.match(/20\d{2}\s*(?:학년도|년도?)?/)?.[0]?.trim()
        : undefined,
    !grade.test(plain) && prior.match(grade)?.[0],
    !enrollment.test(plain) && prior.match(enrollment)?.[0],
    !cohort.test(plain) && prior.match(cohort)?.[0],
    !dept.length && deptName,
    ...old.filter((key) => !current.some((c) => c === key || (c.endsWith("복학") && key.endsWith("복학")))),
    !newPeriod && !revision.test(plain) && !/원래|최초|연장 전/.test(plain) && prior.match(revision)?.[0],
    clarification && planQuestion(prior).fields.join(" "),
  ]
    .filter(Boolean)
    .join(" ");
  if (!context && !current.length) return { resolved: plain };
  const resolved = [context, plain].filter(Boolean).join(" ").trim();
  return { resolved, parentId: previous?.id };
}

export function followUps(item: HistoryItem) {
  const prior = item.turn?.resolved;
  if (!prior || !priorTopics(prior, item).length) return [];
  const candidates =
    item.result.kind === "notice" || /학금|복학|신청|입학|생활관|기숙사|전과|수시|정시|대학원/.test(prior)
      ? ["신청 기간은 언제야?", "신청 대상은?", "필요한 서류는?", "신청 방법은?", "문의처는?"]
      : /도서관|센터|사무실/.test(prior)
        ? ["운영 시간은?", "위치는 어디야?", "연락처는?"]
        : ["필요한 조건은?", "예외가 있어?", "문의처는?"];
  const asked = planQuestion(prior).fields;
  return candidates
    .filter(
      (candidate) =>
        !planQuestion(candidate).fields.some((f) => asked.includes(f)) && resolveTurn(candidate, item).parentId,
    )
    .slice(0, 3);
}

export function threadOf(item: HistoryItem, history: HistoryItem[]) {
  const chain = [item];
  const seen = new Set([item.id]);
  while (chain.length < 25) {
    const parent = history.find((other) => other.id === chain[0].turn?.parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    chain.unshift(parent);
  }
  return chain;
}
