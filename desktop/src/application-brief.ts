import {
  academicNoticeBundles,
  academicNoticeLabel,
  academicNoticeRequest,
  academicTerm,
  applicationTopics,
  sameAcademicNoticeTitle,
} from "./academic-notices.ts";
import { groundNoticePeriod, groupedApplicationPeriods, noticeRevision } from "./notice-deadline.ts";
import { noticeLocation } from "./nsu-source.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { planQuestion, questionFocus } from "./question-plan.ts";
import type { CampusCatalog } from "./campus-catalog.ts";
import type { CampusInfoResult, Evidence, NoticeInput, NoticeSchedule } from "./contracts.ts";
import type { Bundle } from "./documents.ts";

type Section = CampusInfoResult["sections"][number];
type Scope = NonNullable<ReturnType<typeof academicNoticeRequest>>;

function bodyProofs(bundle: Bundle): Evidence[] {
  return bundle.passages.flatMap(({ text, ...p }) =>
    p.kind === "official" && !p.extraction && !p.fileName && p.url === bundle.url
      ? [{ ...p, title: bundle.title, quote: text }]
      : [],
  );
}

export function headerConflict(row: Evidence) {
  const title = academicTerm(row.title, true);
  const header =
    /^\s*[\[【(]?\s*(20\d{2})\s*(?:학년도|년)?\s*[-.]?\s*([12])\s*학기.{0,35}?(?:안내|공고|신청서)/.exec(row.quote);
  if (!title || !header || (title.year === header[1] && title.semester === header[2])) return undefined;
  return {
    heading: "적용 학기 확인",
    text:
      "제목에는 " +
      title.year +
      "학년도 " +
      title.semester +
      "학기, 본문 첫 줄에는 " +
      header[1] +
      "학년도 " +
      header[2] +
      "학기라고 적혀 있어요. 어느 일정이 적용되는지 학교에 확인해 주세요.",
    evidence: [{ ...row, quote: header[0].trim() }],
  };
}

function dates(heading: string, schedule: NoticeSchedule): Section {
  if (!schedule.start || !schedule.end) return { heading, text: schedule.status, evidence: schedule.evidence };
  const clean = (s: string) => s.replace(" · 시각 미표기", " (시각 미기재)");
  return {
    heading,
    text: "시작  " + clean(schedule.start) + "\n마감  " + clean(schedule.end),
    period: { start: schedule.start, end: schedule.end, status: schedule.status, revision: schedule.revision },
    evidence: schedule.evidence,
  };
}

// Extract complete labelled blocks. An isolated heading, a truncated block,
// or two different versions of a field cannot supply a single answer.
export function labelledSections(rows: Evidence[], fields: string[]) {
  const headings: Record<string, RegExp> = {
    "신청 방법": /^(?:신청|접수|지원)(?:방법|절차|경로)$/,
    "제출 서류": /^(?:제출서류|구비서류|준비물|필요서류)$/,
    "신청 대상": /^(?:신청|접수|지원|참여|모집|참가)(?:대상|자격|조건)$/,
    금액: /^(?:참가비|수강료|비용|지원금액|참여비)$/,
    연락처: /^(?:[가-힣]{0,8}문의(?:처|전화)?|연락처)$/,
  };
  const boundary =
    /(?:^|\s)(?:(?:\d{1,2}[.)]|[가-하]\.|[○●■◆※])\s*)?((?:신청|접수|지원|참여|모집|참가)\s*(?:절차|방법|경로|대상|자격|조건|기간|일정)|(?:제출|구비|필요)\s*서류|준비물|참가비|수강료|비용|참여비|지원\s*금액|[가-힣]{0,8}문의(?:처|전화)?|연락처|유의사항|발\s*표|선발\s*기준|신청\s*제한|제출\s*장소)(?=\s|[:：])/g;
  const groups = new Map<string, Map<string, Evidence>>();
  for (const row of rows) {
    if (row.kind !== "official" || row.extraction) continue;
    const marks = [...row.quote.matchAll(boundary)];
    for (const [i, m] of marks.entries()) {
      const field = fields.find((f) => headings[f]?.test(m[1].replace(/\s/g, "")));
      if (!field) continue;
      const start = m.index + m[0].lastIndexOf(m[1]);
      const block = row.quote.slice(start, marks[i + 1]?.index);
      const stop = block.search(/\s(?:\d{1,2}\.\s+(?=[가-힣])|[○●◆■]|(?:0[1-9])\s+[가-힣])/);
      const quote = (stop < 0 ? block : block.slice(0, stop)).trim();
      const value = quote.slice(m[1].length).replace(/^[\s:：]+/, "");
      if (
        value.length < 2 ||
        value.length > 340 ||
        /^(?:및|참조|참고|별첨|붙임|첨부파일\s*참조)$/.test(value) ||
        /[➜→,(~]$/.test(value) ||
        (!marks[i + 1] && stop < 0 && row.quote.length >= 1200) ||
        (field === "연락처" && !/\d{3,4}[- ]\d{4}|@/.test(value)) ||
        (field === "금액" && !/무료|무상|\d[\d,.]*\s*만?\s*원/.test(value))
      )
        continue;
      const map = groups.get(field) ?? new Map();
      map.set(value, { ...row, quote });
      groups.set(field, map);
    }
  }
  return fields.flatMap((field): Section[] => {
    const group = groups.get(field);
    if (!group?.size) return [];
    if (group.size > 1)
      return [
        {
          heading: field,
          text: "공식 자료마다 내용이 달라요. 아래 근거에서 적용 대상을 확인해 주세요.",
          evidence: [...group.values()].slice(0, 3),
        },
      ];
    const [[text, proof]] = group;
    return [{ heading: field, text, evidence: [proof] }];
  });
}

// The title must identify one particular notice. Do not combine the cost
// from one event with the eligibility requirements from a different event.
export function namedNoticeFields(question: string, notices: Bundle[]) {
  const focus = questionFocus(question)?.replace(/\s/g, "");
  if (
    !focus ||
    focus.length < 3 ||
    /(?:맞아|사실|비교|차이|가능할까|나도|내가|제가|학번|학년(?!도)|이상|이하|예외|제외|학기|20\d{2})/.test(
      question,
    )
  )
    return;
  const fields = planQuestion(question).fields;
  if (fields.some((f) => !["신청 대상", "신청 방법", "제출 서류", "금액", "연락처"].includes(f))) return;
  const matched = notices.filter((b) => noticeLocation(b.url) && b.title.replace(/\s/g, "").includes(focus));
  if (matched.length !== 1 || noticeRevision(matched[0].title)) return;
  const [bundle] = matched;
  const proofs = bodyProofs(bundle);
  if (!proofs.length || headerConflict(proofs[0])) return;
  const sections = labelledSections(proofs, fields);
  if (!sections.length) return;
  const missing = fields.filter((f) => !sections.some((s) => s.heading === f));
  return { title: bundle.title, sections, missing };
}

function periodRows(
  scope: Scope,
  bundles: Bundle[],
  question: string,
  checkedAt: string,
  paired: boolean,
): Section[] {
  const heading = scope.topic + " 신청";
  const rows = bundles.flatMap(bodyProofs);
  const missing = (text: string, evidence: Evidence[] = []) => [{ heading, text, evidence }];
  if (!rows.length) return missing("해당 학기의 공식 신청 기간을 찾을 수 없어요.");
  for (const b of bundles) {
    const first = bodyProofs(b)[0];
    const conflict = first && headerConflict(first);
    if (conflict) return [{ ...conflict, heading: heading + " · 학기 불일치" }];
  }
  const tables = rows.flatMap((row) => {
    const table = groupedApplicationPeriods(row, checkedAt);
    return table ? [table] : [];
  });
  if (tables.length) {
    if (tables.length !== 1 || !tables[0].length || bundles.length > 1)
      return missing("대상별 날짜를 구분하기 어려워요. 공지의 신청 기간 표를 확인해 주세요.");
    const wanted = question.match(/재학생|복학생|재입학생/g) ?? [];
    const selected = tables[0].filter((r) => !wanted.length || wanted.some((name) => r.label.includes(name)));
    if (!selected.length) return missing("질문한 대상의 신청 기간을 확인할 수 없어요.");
    return selected.map(({ label, schedule }) => dates(scope.topic + " · " + label, schedule));
  }
  const schedule = groundNoticePeriod(scope.query + " 신청 기간", rows, checkedAt);
  if (!schedule) return missing("공식 공지에서 시작일과 마감일을 함께 확인할 수 없어요.");
  const leave = schedule.evidence[0]?.quote.match(/(미등록|등록)\s*휴학/)?.[1];
  const requestedLeave = scope.topic === "휴학" ? question.match(/(미등록|등록)\s*휴학/)?.[1] : undefined;
  if (requestedLeave && leave !== requestedLeave) {
    return missing("질문한 휴학 유형의 신청 기간을 확인할 수 없어요.");
  }
  return [dates(leave ? leave + " 휴학 신청" : paired ? heading : "신청 기간", schedule)];
}

export async function readApplicationBrief(
  campus: Pick<CampusCatalog, "search">,
  input: NoticeInput,
  signal: AbortSignal,
  checkedAt = new Date().toISOString(),
): Promise<CampusInfoResult | undefined> {
  const q = input.text;
  if (
    input.kind !== "text" ||
    input.verify ||
    input.attachment ||
    q.length > 200 ||
    /맞아|맞나요|사실|진짜|정정|연장|변경|전후|대학원|계절학기|(?<!복|휴|입)학과|신입생|대상별\s*자격|장학|기숙사|생활관|발표|성적|학점|군휴학|군복학|졸업|등록금|합격|서류\s*(?:제출\s*)?마감/.test(
      q,
    )
  )
    return;
  const topics = applicationTopics(q);
  if (!topics.length || topics.length > 2 || topics.some((t) => /수강|등록금/.test(t))) return;
  const fields = planQuestion(q).fields;
  if (
    !fields.includes("신청 기간") ||
    fields.some((f) => !["신청 기간", "신청 방법", "제출 서류", "신청 대상", "연락처"].includes(f))
  )
    return;
  const paired = topics.length === 2;
  if (paired && /이번\s*학기.*다음\s*학기|다음\s*학기.*이번\s*학기|지난\s*학기.*(?:이번|다음)\s*학기/.test(q))
    return;
  if (
    paired &&
    (!/비교|각각|차이|둘 다|(?:과|와|이랑|랑|및|하고|,|·)\s*(?:복학|휴학|재입학|전과|복수\s*전공|부전공)/.test(q) ||
      fields.length !== 1)
  )
    return;
  if (!paired && fields.length === 1 && !/전과|복수전공|부전공|재입학|휴학/.test(topics[0])) return;
  if (
    /일반\s*휴학|질병|군복무|육아|창업\s*휴학|휴학\s*연기|상담|휴학\s*최대|몇\s*년|언제\s*부터\s*가능한지/.test(q)
  )
    return;
  const termText = q.replace(/복학|휴학|전과|재입학|복수\s*전공|부\s*전공/g, " ");
  const shared =
    paired && topics.includes("복학") && !/학기|20\d{2}|올해|내년|작년|지난해/.test(q) ? "다음 학기" : "";
  const requests = topics.flatMap(
    (t) => academicNoticeRequest([termText, shared, t, "신청 기간"].join(" "), checkedAt) ?? [],
  );
  if (requests.length !== topics.length) return;
  const result: CampusInfoResult = {
    kind: "campus-info",
    title: paired ? topics.join(" · ") + " 신청 기간 비교" : topics[0] + " 신청 안내",
    checkedAt,
    question: q,
    format: paired ? "comparison" : "overview",
    sections: [],
    notes: [],
    sources: [],
  };
  const labels = new Set<string>();
  for (const scope of requests) {
    signal.throwIfAborted();
    const found = await campus.search(scope.query, signal, scope.query, {
      keyword: scope.topic,
      listCandidates: true,
      // Pick the latest applicable term before fetching bodies. If its
      // original is unreadable, an older semester must not take its place.
      periodOrder: (e) => {
        const term = academicTerm(e.title, true);
        return term ? Number(term.year) * 2 + Number(term.semester) : -Infinity;
      },
      accepts: (e) =>
        sameAcademicNoticeTitle(e.title, scope) &&
        !/합격|결과|명단/.test(e.title) &&
        campusPostingTime(e.posted) <= scope.checked,
    });
    const bundles = academicNoticeBundles(found.bundles, scope);
    const label = academicNoticeLabel(scope, bundles[0]);
    if (label) labels.add(label);
    if (found.note) result.notes.push((paired ? scope.topic + " · " : "") + found.note);
    for (const b of bundles)
      if (!result.sources.some((s) => s.url === b.url)) result.sources.push({ url: b.url, label: b.title });
    const unread = found.recentPosts?.find((p) => !p.bodyRead && sameAcademicNoticeTitle(p.title, scope));
    if (unread || found.more) {
      result.sections.push({
        heading: scope.topic + " 신청",
        text: "관련 공지를 모두 확인하지 못했어요. 최신 공지의 신청 기간을 확인해 주세요.",
        evidence: [],
      });
      if (unread) result.sources.push({ url: unread.url, label: unread.title });
      continue;
    }
    const periods = periodRows(scope, bundles, q, checkedAt, paired);
    result.sections.push(...periods);
    if (!paired && !periods.some((r) => r.heading.includes("학기 불일치"))) {
      const details = labelledSections(bundles.flatMap(bodyProofs), fields);
      result.sections.push(...details);
      const missing = fields.filter((f) => f !== "신청 기간" && !details.some((d) => d.heading === f));
      if (missing.length) result.notes.push("공식 원문으로 확인하지 못한 항목이 있어요. " + missing.join(" · "));
    }
  }
  if (labels.size > 1) {
    result.sections = [];
    result.followUp = "두 공지의 적용 학기가 달라요. 몇 학년도 몇 학기를 비교할까요?";
    return result;
  }
  result.scopeLabel = [...labels][0];
  if (result.sections.length > 1 && result.sections.every((s) => s.period)) result.format = "comparison";
  return result;
}
