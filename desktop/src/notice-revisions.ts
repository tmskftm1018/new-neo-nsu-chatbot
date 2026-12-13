import type { CampusCatalog, RecentPost } from "./campus-catalog.ts";
import type { Evidence, NoticeInput, NoticeResult } from "./contracts.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { asksBothNoticePeriods, asksOriginalPeriod, groundNoticeDeadline, groundNoticePeriod, matchingScope, noticeFamily, noticeRevision, noticeTopicMatches } from "./notice-deadline.ts";

const whereDates = /기간|일정|언제|마감|기한|몇\s*시|날짜|시각/;
const correctionQuestion = /정정|변경|연장|최종|당초|원래/;
const otherQuestion = /방법|대상|자격|조건|어떻게|서류\s*(?:제출|마감)|가구원|맞(?:아|나요|는지)|사실|진짜/;
const caption = (post: RecentPost): Evidence =>
  ({ kind: "official", title: post.title, quote: post.title, url: post.url, postedAt: post.posted });
const application = { id: "revised-deadline", label: "신청 마감", claim: "신청 마감 날짜" };
const newestFirst = (a: RecentPost, b: RecentPost) => campusPostingTime(b.posted) - campusPostingTime(a.posted);
const titleKey = (post: RecentPost) => post.title.normalize("NFKC").replace(/\s+/g, "");

const evidenceFor = (post: RecentPost) => post.bundle?.passages.filter(row => row.kind === "official")
  .map(({ text: quote, ...row }): Evidence => ({
    ...row, quote, publisherUrl: row.publisherUrl ?? post.url, postedAt: row.postedAt ?? post.posted,
  })) ?? [];

function candidateQuery(question: string) {
  return question.replace(/(?:알려\s*(?:줘|주세요)|언제\s*(?:부터|까지)?|몇\s*시|어디서|어떻게|바뀐|늘어난|일정|날짜|시각|(?:신청|접수|지원|모집)\s*(?:기간|마감(?:일시|일)?|기한)|마감(?:일시|일)?|(?:정정|변경|연장)(?:\s*(?:됐어|됐|된|전|되기\s*전|후))?|최종|원래|당초|까지|공지|공고)/g, " ")
    .replace(/[?!.]+/g, " ").replace(/\s+/g, " ").trim();
}

export function resolveRevisedNotice(posts: RecentPost[], question: string, checkedAt: string, note?: string): NoticeResult | undefined {
  const groups = new Map<string, RecentPost[]>();
  const now = Date.parse(checkedAt);
  for (const post of posts) {
    const family = noticeFamily(post);
    const date = campusPostingTime(post.posted);
    if (!family || (Number.isFinite(date) && date > now) ||
      !noticeTopicMatches(question, post.title) || !matchingScope(question, caption(post))) continue;
    const list = groups.get(family) ?? [];
    list.push(post);
    groups.set(family, list);
  }
  const revised = [...groups.values()].filter(group => group.some(post => noticeRevision(post.title)));
  if (!revised.length) return undefined;
  const notes = note ? [note] : [];
  const leaders = revised.map(group => group.filter(post => noticeRevision(post.title)).sort(newestFirst)[0]);
  if (new Set(leaders.map(titleKey)).size > 1) {
    const evidence = leaders.slice(0, 5).map(caption);
    return { kind: "notice", title: "변경 공지 확인", checkedAt, items: [], conditions: [],
      schedule: { status: "학기나 신청 대상을 확인해 주세요.", evidence }, notes };
  }

  const group = revised.flat().sort(newestFirst);
  const newest = group.find(post => noticeRevision(post.title))!;
  const evidence = group.flatMap(evidenceFor);
  const base = { kind: "notice" as const, title: newest.title, checkedAt, conditions: [], notes };
  const newestEvidence = evidenceFor(newest);
  const citesRevision = (proof: Evidence) => (proof.publisherUrl ?? proof.url) === newest.url;
  const revision = noticeRevision(newest.title) === "extension" ? "기간 연장 공지 반영" : "정정 공지 반영";
  function resolveVersion(original: boolean, comparison = false): NoticeResult {
    const schedule = groundNoticePeriod(question, evidence, checkedAt, original);
    const deadline = groundNoticeDeadline(application, question, evidence, true, original);
    const newestPeriod = original ? undefined : groundNoticePeriod(question, newestEvidence, checkedAt, false);
    const newestDeadline = original ? undefined : groundNoticeDeadline(application, question, newestEvidence, true, false);
    if ((schedule && !schedule.end) || deadline?.status === "conflict") {
      return { ...base, items: [], schedule: { status: "공식 자료의 마감이 달라 확인이 필요해요.",
        evidence: [...new Map([...(schedule?.evidence ?? []), ...(deadline?.evidence ?? []), caption(newest)]
          .map(proof => [proof.publisherUrl ?? proof.url, proof])).values()].slice(0, 5) } };
    }
    if (schedule?.end && (original || (newestPeriod?.end === schedule.end && schedule.evidence.some(citesRevision)))) {
      const mirrorEvidence = leaders.filter(post => post.url !== newest.url).flatMap(post => {
        const mirror = groundNoticePeriod(question, evidenceFor(post), checkedAt, original);
        return mirror && mirror.start === schedule.start && mirror.end === schedule.end ? mirror.evidence.slice(0, 1) : [];
      });
      return { ...base, title: schedule.evidence[0]?.title ?? base.title, items: [], schedule: {
        ...schedule, evidence: [...schedule.evidence, ...mirrorEvidence].slice(0, 5), revision: original ? undefined : revision,
      } };
    }
    if (deadline?.end && deadline.evidence?.length && (comparison || deadline.status === "supported") &&
      (original || (newestDeadline?.end === deadline.end && deadline.evidence.some(citesRevision)))) {
      if (comparison) return { ...base, items: [], schedule: {
        status: "마감일 확인", end: deadline.end, evidence: deadline.evidence, revision: original ? undefined : revision,
      } };
      return { ...base, title: deadline.evidence[0].title, items: [{ ...application, status: deadline.status, reason: deadline.reason, evidence: deadline.evidence }] };
    }
    return { ...base, items: [], schedule: {
      status: original ? "변경 전 신청 마감 확인 필요" : "변경 공지의 신청 마감 확인 필요", evidence: group.slice(0, 4).map(caption),
    } };
  }
  if (!asksBothNoticePeriods(question)) return resolveVersion(asksOriginalPeriod(question));
  const before = resolveVersion(true, true).schedule!;
  const after = resolveVersion(false, true).schedule!;
  const sources = [...new Map([...after.evidence, ...before.evidence]
    .map(proof => [JSON.stringify([proof.publisherUrl, proof.url, proof.page, proof.quote]), proof])).values()];
  return { ...base, items: [], schedule: {
    originalEnd: before.end ?? null, end: after.end, status: after.status, revision: after.revision,
    evidence: sources.slice(0, 6),
  } };
}

export async function readExplicitRevisedNotice(
  campus: Pick<CampusCatalog, "search">, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(),
) {
  const comparison = asksBothNoticePeriods(input.text);
  if (input.kind !== "text" || input.verify || input.attachment || !whereDates.test(input.text) ||
    (!correctionQuestion.test(input.text) && !asksOriginalPeriod(input.text)) ||
    otherQuestion.test(input.text) || (!comparison && /비교/.test(input.text))) return undefined;
  const query = candidateQuery(input.text);
  if (!/[가-힣]{2}/.test(query)) return undefined;
  const found = await campus.search(query, signal, input.text, { listCandidates: true, accepts: entry =>
    noticeTopicMatches(input.text, entry.title) && matchingScope(input.text, { kind: "official", title: entry.title, quote: entry.title }),
  });
  const posts = found.recentPosts ?? [];
  const result = resolveRevisedNotice(posts, input.text, checkedAt, found.note);
  if (result || !comparison) return result;
  return {
    kind: "notice", title: "변경 공지 확인", checkedAt, items: [], conditions: [], notes: found.note ? [found.note] : [],
    schedule: { originalEnd: null, status: "변경 공지의 신청 마감 확인 필요", evidence: posts.slice(0, 4).map(caption) },
  } satisfies NoticeResult;
}
