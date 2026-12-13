import { resolveRelativeYear, academicTerm, currentAcademicTerm, moveTerm } from "./academic-notices.ts";
import type { CampusCatalog, RecentPost } from "./campus-catalog.ts";
import { campusPostingTime } from "./campus-dates.ts";
import type { Evidence, NoticeInput, NoticeResult } from "./contracts.ts";
import { groundNoticePeriod } from "./notice-deadline.ts";
import { boardUrl, noticeLocation, nsuBoards } from "./nsu-source.ts";
import { workStudyApplicationQuestion, workStudyApplicationTitle } from "./work-study-scope.ts";
import { resolveRevisedNotice } from "./notice-revisions.ts";

const scholarshipBoard = nsuBoards.find(board => board.id === 3)!;
const termNumber = (term: { year: string; semester: string }) => Number(term.year) * 2 + Number(term.semester);
const titleTerm = (title: string) => termNumber(academicTerm(title, true) ?? { year: "", semester: "" });
const roundIn = (text: string) => /(?<!\d)([1-9])\s*차/.exec(text)?.[1];

export async function readWorkStudyApplication(
  campus: Pick<CampusCatalog, "search">, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(),
): Promise<NoticeResult | undefined> {
  if (input.kind !== "text" || input.attachment || input.verify || !workStudyApplicationQuestion(input.text)) return undefined;
  const checked = Date.parse(checkedAt);
  if (!Number.isFinite(checked)) return undefined;
  const text = resolveRelativeYear(input.text.normalize("NFKC"),checkedAt);
  const current = currentAcademicTerm(checked);
  const offset = /지난\s*학기|저번\s*학기/.test(text) ? -1 : /다음\s*학기|다가오는\s*학기/.test(text) ? 1 :
    /이번\s*학기|현재\s*학기/.test(text) ? 0 : undefined;
  const explicitYear = /\b20\d{2}\b/.exec(text)?.[0];
  const term = academicTerm(text, true) ?? (offset !== undefined && !explicitYear ? moveTerm(current, offset) : undefined);
  const year = term?.year ?? explicitYear;
  const semester = term?.semester ?? /(?<!\d)([12])\s*학기/.exec(text)?.[1];
  const round = roundIn(text);
  const label = [year && year + "학년도", semester && semester + "학기", "국가근로장학금", round && round + "차 신청"].filter(Boolean).join(" ");
  let newestSeen = -Infinity;
  const candidates = new Map<string, RecentPost>();
  const errors = new Set<string>();
  const accepts = ({ title, posted }: { title: string; posted: string }) => {
    const target = academicTerm(title, true);
    if (!target || !workStudyApplicationTitle(title) || (round && round !== roundIn(title))) return false;
    const published = campusPostingTime(posted);
    if (Number.isFinite(published) && published > checked) return false;
    if ((year && target.year !== year) || (semester && target.semester !== semester)) return false;
    const value = termNumber(target);
    if (value < newestSeen) return false;
    return Boolean(year) || (value >= termNumber(current) && value <= termNumber(current) + 1);
  };
  const latest = () => {
    const newestTerm = Math.max(...[...candidates.values()].map(candidate => titleTerm(candidate.title)));
    return [...candidates.values()].filter(candidate => titleTerm(candidate.title) === newestTerm)
      .sort((a, b) => b.posted.localeCompare(a.posted));
  };

  for (const keyword of ["국가근로장학금", "국가근로"]) {
    const found = await campus.search(keyword, signal, keyword,
      { boardIds: [scholarshipBoard.id], accepts, periodOrder: entry => titleTerm(entry.title), exclude: new Set(candidates.keys()), listCandidates: true });
    if (found.note?.includes("실시간 검색 응답을 받지 못했어요")) errors.add("학교 게시판의 실시간 검색 응답을 일부 받지 못했어요.");
    for (const candidate of found.recentPosts ?? []) {
      if (noticeLocation(candidate.url)?.board.id === scholarshipBoard.id && accepts(candidate)) {
        candidates.set(candidate.url, candidate);
      }
    }
    const relevant = latest();
    if (relevant.length) newestSeen = titleTerm(relevant[0].title);
    // A shorter name can expose a newer term even when the first match was readable.
    if (keyword === "국가근로장학금" && !year && !semester && newestSeen <= termNumber(current)) continue;
    const revised = resolveRevisedNotice(relevant, input.text, checkedAt, found.note);
    if (revised) {
      if (keyword === "국가근로" || revised.schedule?.end || revised.items.some(item => item.status === "supported")) return revised;
      continue;
    }
    const checkedSchedules = relevant.flatMap(candidate => {
      const proof: Evidence[] = candidate.bundle?.passages.filter(passage => passage.kind === "official")
        .map(({ text: quote, ...passage }) => ({ ...passage, quote, publisherUrl: passage.publisherUrl ?? candidate.url })) ?? [];
      const schedule = groundNoticePeriod(candidate.title, proof, checkedAt);
      return schedule?.start && schedule.end ? [{ candidate, schedule }] : [];
    });
    const selected = checkedSchedules.find(({ schedule }) => schedule.status === "접수 기간") ??
      checkedSchedules.find(({ schedule }) => schedule.status === "접수 예정") ?? checkedSchedules[0];
    if (selected && (keyword === "국가근로" || selected.candidate === relevant[0])) {
      const { candidate, schedule } = selected;
      return { kind: "notice", title: candidate.title, checkedAt, conditions: [], items: [], schedule,
        notes: [...errors, ...(candidate.bundle?.notices ?? [])] };
    }
  }
  const relevant = latest();
  const evidence: Evidence[] = relevant.length ? relevant.map(post => ({
    title: post.title, kind: "official", url: post.url, postedAt: post.posted, quote: post.title,
  })) : [{ title: "남서울대 장학 공지", kind: "official", url: boardUrl(scholarshipBoard), quote: "남서울대 장학 공지" }];
  return {
    kind: "notice", title: relevant[0]?.title ?? label, checkedAt, conditions: [], items: [],
    schedule: { status: relevant.length ? "신청 기간 확인 필요" : "공식 공지 확인 필요", evidence },
    notes: [...errors, relevant.length ? "공식 게시글을 찾았지만 학생 신청 기간을 확정하지 못했어요."
      : "해당 학기의 국가근로장학금 신청 공지를 찾지 못했어요."],
  };
}
