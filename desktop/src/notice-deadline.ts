import type { Claim, Evidence, NoticeSchedule, PdfOcrField, Status } from "./contracts.ts";
import { workStudyApplicationTitle } from "./work-study-scope.ts";
import { campusPostingTime } from "./campus-dates.ts";
import {sameNamedInstitution} from "./notice-scope.ts";

type DateMark = { year?: number; month: number; day: number; clock?: string; start: number; end: number };
type DateValue = { year: number; month: number; day: number; clock?: string };
type Version = "original" | "extension" | "correction";
type Deadline = { value: DateValue; evidence: Evidence; version?: Version };
type Finding = { status: Status; reason: string; evidence?: Evidence[]; end?: string };
type Window = Deadline & { start: DateValue };

const datePattern = /(?<![\d.])(?:(20\d{2})[ .\s]*(?:년|[./-])\s*)?(\d{1,2})\s*(?:월|[./-])\s*(\d{1,2})(?![\d:/-])(?:\s*일|\.(?!\d))?/g;
const weekday = /^\s*(?:\(\s*[월화수목금토일](?:요일)?\s*\)\s*)?/;
const clockPattern = /^\s*(?:(오전|오후)\s*)?(\d{1,2})(?::(\d{2})(?!\d)|\s*시(?:\s*(\d{1,2})\s*분)?)/;
const requestRole = /(?:신청|접수|모집|지원)\s*(?:기간|일정|마감(?:일시|일)?|기한|은|는)?|마감(?:일시|일)?|기한/g;
const competingRole = /(?:서류\s*제출|가구원\s*동의|선발|발표|발송|지급|개강|환불|등록금|등록\s*기간|결과|근로\s*기간|제출)\s*(?:마감(?:일시|일)?|기한|기간|일정)?/g;
const until = /^\s*(?:까지|마감)/;
const range = /^(?:\s*(?:[~〜∼–—]|-\s|부터)\s*)$/;
const deadlineItem = /마감|기한|언제\s*까지|접수\s*종료|신청\s*종료|몇\s*시까지/;
const yk = /(?:20\d{2}\s*(?:학년도|년|년도)?\s*[-.년]?\s*)?[12]\s*학기/;
export const pdfApplicationLabel = /(?:(?:사전|학생|온라인|인터넷)\s*)?(?:신청|접수|모집|지원|참가|참여)\s*(?:기간|(?:마감|기한)(?:일시|일)?|대상|자격)(?![가-힣])/;

export function pdfApplicationRole(label: string): PdfOcrField["role"] | undefined {
  if (pdfApplicationLabel.exec(label)?.[0] !== label) return undefined;
  return /대상|자격/.test(label) ? "eligibility" : /마감|기한/.test(label) ? "deadline" : "period";
}

function clockOf(time: RegExpExecArray) {
  const hour = Number(time[2]);
  const minute = Number(time[3] ?? time[4] ?? 0);
  if (minute > 59 || (time[1] ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  const hours = time[1] ? hour % 12 + (time[1] === "오후" ? 12 : 0) : hour;
  return String(hours).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
}

function getDates(text: string, dayOfWeek = weekday) {
  return [...text.matchAll(datePattern)].flatMap((match): DateMark[] => {
    const end = match.index + match[0].length;
    const skip = dayOfWeek.exec(text.slice(end))?.[0].length ?? 0;
    const afterDate = text.slice(end + skip);
    const comma = /^\s*[,，]\s*/.exec(afterDate)?.[0].length ?? 0;
    const time = clockPattern.exec(afterDate.slice(comma));
    const clock = time ? clockOf(time) : undefined;
    if (time && !clock) return [];
    return [{
      year: match[1] ? Number(match[1]) : undefined, month: Number(match[2]), day: Number(match[3]),
      clock,
      start: match.index, end: end + skip + (time ? comma + time[0].length : 0),
    }];
  });
}

function lastIndex(text: string, marker: RegExp) { return [...text.matchAll(marker)].at(-1)?.index ?? -1; }

function valid(value: DateValue) {
  const day = new Date(Date.UTC(value.year, value.month - 1, value.day));
  return day.getUTCFullYear() === value.year && day.getUTCMonth() + 1 === value.month && day.getUTCDate() === value.day;
}

function extractDeadlines(source: string): DateMark[] {
  const text = source.normalize("NFKC");
  const marks = getDates(text);
  return marks.flatMap((mark, index) => {
    const previous = marks[index - 1];
    const next = marks[index + 1];
    const prefix = text.slice(Math.max(previous?.end ?? 0, mark.start - 62), mark.start);
    const lastBoundary = Math.max(prefix.lastIndexOf(";"), prefix.lastIndexOf("。"), prefix.lastIndexOf("\n"));
    const local = prefix.slice(lastBoundary + 1);
    const connects = previous && range.test(text.slice(previous.end, mark.start));
    const initial = connects && text.slice(Math.max(marks[index - 2]?.end ?? 0, previous.start - 62), previous.start);
    const surrounding = initial || local;
    const relevant = lastIndex(surrounding.replace(competingRole, role => " ".repeat(role.length)), requestRole);
    if (relevant < 0 || lastIndex(surrounding, competingRole) > relevant) return [];
    if (next && range.test(text.slice(mark.end, next.start))) return [];
    const tail = text.slice(mark.end);
    const explicit = /마감|기한|[~〜∼]/.test(local) || until.test(tail);
    if (!connects && !explicit) return [];
    const startYear = connects ? previous.year : undefined;
    const rollover = connects && mark.month < previous.month ? 1 : 0;
    return [{ ...mark, year: mark.year ?? (startYear ? startYear + rollover : undefined) }];
  });
}

function academicScope(text: string) {
  const scope = yk.exec(text)?.[0];
  return {
    year: (scope ?? text).match(/20\d{2}(?!\d)/)?.[0],
    semester: scope?.match(/([12])\s*학기/)?.[1],
    leave: text.match(/(미등록|등록)\s*휴학/)?.[1],
  };
}

export function matchingScope(question: string, evidence: Evidence) {
  const target = academicScope(question);
  const title = academicScope(evidence.title);
  const context = academicScope(evidence.quote);
  const actualLeave = context.leave ?? title.leave;
  return (!target.year || !title.year || target.year === title.year) &&
    (!target.semester || !title.semester || target.semester === title.semester) &&
    (!target.leave || target.leave === actualLeave);
}

function dateOf(mark: DateMark): DateValue | undefined {
  if (!mark.year) return undefined;
  const value = { year: mark.year, month: mark.month, day: mark.day, clock: mark.clock };
  return valid(value) ? value : undefined;
}

const dayKey = (value: DateValue) => [value.year, value.month, value.day].join("-");
const format = ({ year, month, day, clock }: DateValue) => year + "년 " + month + "월 " + day + "일" + (clock ? " " + clock : "");
const formatWithPrecision = (value: DateValue) => format(value) + (value.clock ? "" : " · 시각 미표기");
const stamp = (value: DateValue, end = false) => Date.parse(
  [value.year, String(value.month).padStart(2, "0"), String(value.day).padStart(2, "0")].join("-") +
  "T" + (value.clock ? value.clock + ":00" : end ? "23:59:59.999" : "00:00:00") + "+09:00",
);

export function readPdfApplicationDates(field: PdfOcrField) {
  if (field.role === "eligibility") return undefined;
  const text = field.value.normalize("NFKC").replace(/\s*\([\p{L}\p{N}{}\s]{1,5}\)\s*/gu, " ");
  const dates = getDates(text);
  if (!dates.length || dates.length > 2) return undefined;
  const first = dates[0];
  if (!/^[\s|:：~〜∼-]*$/.test(text.slice(0, first.start))) return undefined;
  if (!/^\s*(?:까지|마감)?[\s.]*$/.test(text.slice(dates.at(-1)!.end))) return undefined;
  if (dates.length === 1) {
    const end = dateOf(first);
    const explicitEnd = field.role === "deadline" || /^\s*[~〜∼]/.test(text) || /까지|마감/.test(text.slice(first.end));
    return end && explicitEnd ? { end, start: undefined } : undefined;
  }
  const [, last] = dates;
  const start = dateOf(first);
  const end = dateOf({ ...last, year: last.year ?? (first.year ? first.year + Number(last.month < first.month) : undefined) });
  if (!start || !end || !range.test(text.slice(first.end, last.start)) || stamp(start) > stamp(end, true)) return undefined;
  return { start, end };
}

export function verifiedPdfField(proof: Evidence | undefined): proof is Evidence & { pdfOcrField: PdfOcrField; page: number } {
  if (proof?.kind !== "official" || proof.extraction !== "ocr" || !Number.isSafeInteger(proof.page) || !proof.page ||
    proof.page < 1 || !proof.pdfOcrField || pdfApplicationRole(proof.pdfOcrField.label) !== proof.pdfOcrField.role ||
    !proof.url || !URL.canParse(proof.url)) return false;
  const file = new URL(proof.url);
  const address = proof.publisherUrl ?? proof.url;
  if (!URL.canParse(address)) return false;
  const publisher = new URL(address);
  return file.protocol === "https:" && file.origin === publisher.origin && (publisher.hostname === "nsu.ac.kr" || publisher.hostname.endsWith(".nsu.ac.kr") ||
    publisher.hostname === "www.namseoul.net") && proof.quote === proof.pdfOcrField.label + " " + proof.pdfOcrField.value;
}

const revisionTag = /[\[(]\s*(?:(?:신청|접수|모집|지원)\s*)?(?:기간\s*|일정\s*)?(?:연장|정정|변경|수정)(?=[\]\s)~:〜∼])[^)\]]*[\])]/g;
const revisionSuffix = /(?:\s*[-:]\s*)?(?:(?:신청|접수|모집|지원)\s*)?(?:기간\s*|일정\s*|마감(?:일|일시)?\s*)?(?:연장|정정|변경|수정)(?:\s*(?:공지|공고|안내))?\s*$/;
export function noticeRevision(title: string): Exclude<Version, "original"> | undefined {
  const text = title.normalize("NFKC");
  const marker = [...text.matchAll(revisionTag)].at(-1)?.[0] ?? revisionSuffix.exec(text)?.[0];
  if (!marker || !/^[\[(]|기간|일정|마감|정정|변경|수정/.test(marker.trimStart())) return undefined;
  return /연장/.test(marker) ? "extension" : "correction";
}

export function extensionTitleDate(title: string, year: number, winter: boolean) {
  const text = title.normalize("NFKC");
  if (noticeRevision(text) !== "extension") return undefined;
  const marker = /(?:기간\s*)?연장\s*/g;
  const end = [...text.matchAll(marker)].at(-1);
  if (!end) return undefined;
  const tail = text.slice(end.index + end[0].length);
  const marks = getDates(tail);
  if (marks.length !== 1) return undefined;
  const [mark] = marks;
  const prefix = tail.slice(0, mark.start);
  const suffix = tail.slice(mark.end);
  if (!/^[\s(:：~〜∼]*(?:마감(?:일|일시)?[\s:：]*)?$/.test(prefix) ||
    !/^\s*(?:까지|마감)?\s*[.)\]]*\s*(?:공지|안내)?\s*$/.test(suffix) ||
    !(/[~〜∼]|마감/.test(prefix) || /까지|마감/.test(suffix)) ||
    (!mark.year && winter && mark.month <= 3)) return undefined;
  const date = dateOf({ ...mark, year: mark.year ?? year });
  return date && format({ ...date, clock: undefined });
}

export const asksOriginalPeriod = (question: string) =>
  /원래|당초|기존(?:[과와]|\s*(?:(?:신청|접수|모집|지원)\s*)?(?:마감|기한|기간|일정|날짜))|(?:연장|정정|변경)\s*(?:되기\s*)?(?:이전|전)(?=$|[\s.,!?·/]|(?:은|는|이|의|과|와|을|를|에)(?![가-힣]))/.test(question);

export const asksBothNoticePeriods = (question: string) =>
  /(?:연장|정정|변경)\s*(?:되기\s*)?(?:이전|전)\s*(?:(?:[·/,.ㆍ]|과|와|이랑|및)\s*)?(?:이후|후)/.test(question) ||
  (asksOriginalPeriod(question) && /최종|(?:연장|정정|변경)(?:\s*(?:된\s*뒤|이후|후)|(?:된)?\s*(?:(?:신청|접수|모집|지원)\s*)?(?:마감|기한|날짜|기간))|바뀐\s*(?:마감|기한|날짜|기간)/.test(question));

export function noticeFamily(proof: Pick<Evidence, "title" | "url" | "publisherUrl">) {
  const address = proof.publisherUrl ?? proof.url;
  if (!address || !URL.canParse(address)) return "";
  const url = new URL(address);
  const board = url.searchParams.get("menu_id");
  if (url.protocol !== "https:" || !(url.hostname === "nsu.ac.kr" || url.hostname.endsWith(".nsu.ac.kr")) ||
    !board || !url.searchParams.has("board_content_id")) return "";
  const title = proof.title.normalize("NFKC");
  const scope = academicScope(title);
  const original = title.replace(revisionTag, "").replace(revisionSuffix, "")
    .replace(/\(\s*[~〜∼]?\s*\d{1,2}[./월]\s*\d{1,2}(?:일)?\s*(?:까지)?\s*\)\s*$/, "")
    .replace(/(?:\s*(?:안내|공고|공지))+\s*$/, "").replace(/(?:\s*장학생)?\s*(?:선발|모집)\s*$/, "");
  const name = (scope.semester ? original.replace(yk, "") : original).replace(/[^\p{L}\p{N}]/gu, "");
  return scope.year && name.length >= 4 ? [url.hostname.replace(/^www\./, ""), board, scope.year, scope.semester, name].join("|") : "";
}

function postingTime(proof: Evidence) {
  return proof.postedAt ? campusPostingTime(proof.postedAt) : NaN;
}

function revisedCandidates<T extends Deadline>(candidates: T[], before: boolean) {
  if (before) {
    return { current: candidates.filter(row => row.version === "original" || !noticeRevision(row.evidence.title)), revision: undefined };
  }
  const removed = new Set<T>();
  let revision: string | undefined;
  for (const newer of candidates) {
    const version = newer.version ?? noticeRevision(newer.evidence.title);
    const family = noticeFamily(newer.evidence);
    if (!family || !version || version === "original" || !Number.isFinite(postingTime(newer.evidence))) continue;
    const related = candidates.filter(older => older !== newer && noticeFamily(older.evidence) === family &&
      (older.evidence.publisherUrl ?? older.evidence.url) !== (newer.evidence.publisherUrl ?? newer.evidence.url) &&
      postingTime(newer.evidence) > postingTime(older.evidence));
    for (const older of related) {
      if (version === "extension") {
        const laterDay = stamp({ ...newer.value, clock: undefined }) > stamp({ ...older.value, clock: undefined });
        const laterClock = dayKey(newer.value) === dayKey(older.value) && newer.value.clock && older.value.clock && newer.value.clock > older.value.clock;
        if (!laterDay && !laterClock) continue;
      }
      removed.add(older);
      revision = version === "extension" ? "기간 연장 공지 반영" : "정정 공지 반영";
    }
  }
  return { current: candidates.filter(candidate => !removed.has(candidate)), revision };
}

const applicationLabel = /(?:온라인\s*접수|인터넷\s*접수|복학\s*신청\s*기간|수강\s*(?:신청|정정)\s*기간|휴학\s*연기|등록\s*기간|신청\s*기간|접수\s*기간|모집\s*기간|지원\s*기간|신청\s*일정|접수\s*일정)/g;
const changedRow = /(?:신청|접수|모집|지원)\s*기간\s*[-:：·]?\s*(?:구분\s*[:：]\s*)?(?:당초|기존|변경\s*전)\s*(?:→|⇒|->)\s*(?:변경(?:\s*후)?|정정|연장)\s*(?:[-·]\s*)?(?:(?:접수|신청)\s*[:：]\s*)?$/;

function datedWindow(text: string, start: DateMark, end: DateMark) {
  if (!range.test(text.slice(start.end, end.start))) return undefined;
  const first = dateOf(start);
  const last = dateOf({ ...end, year: end.year ?? (start.year ? start.year + Number(end.month < start.month) : undefined) });
  if (!first || !last || stamp(first) > stamp(last, true)) return undefined;
  return { start: first, value: last };
}

function changedApplicationWindows(question: string, proof: Evidence, before: boolean): Window[] | undefined {
  if (proof.kind !== "official" || proof.extraction || !noticeFamily(proof)) return undefined;
  const revision = noticeRevision(proof.title);
  if (!revision) return undefined;
  const text = proof.quote;
  const marks = getDates(text);
  let hasComparison = false;
  const windows = marks.flatMap((first, index): Window[] => {
    const offset = Math.max(marks[index - 1]?.end ?? 0, first.start - 140);
    const header = changedRow.exec(text.slice(offset, first.start));
    if (!header) return [];
    hasComparison = true;
    if (/수강\s*신청/.test(question) && /\d\s*학년|\d\s*차/.test(question)) return [];
    const [oldEnd, nextStart, nextEnd] = marks.slice(index + 1, index + 4);
    const original = oldEnd && datedWindow(text, first, oldEnd);
    if (!original) return [];
    const updated = nextStart && nextEnd && /^\s*(?:→|⇒|->)\s*$/.test(text.slice(oldEnd.end, nextStart.start))
      ? datedWindow(text, nextStart, nextEnd) : undefined;
    if (!before && (!updated || (revision === "extension" && stamp(updated.value, true) <= stamp(original.value, true)))) return [];
    const window = before ? original : updated;
    return window ? [{ ...window, version: before ? "original" : revision,
      evidence: { ...proof, quote: text.slice(offset + header.index, updated ? nextEnd.end : oldEnd.end).trim() } }] : [];
  });
  return hasComparison ? windows : undefined;
}

function activeState(start: DateValue | undefined, end: DateValue, checkedAt: string) {
  const checked = Date.parse(checkedAt);
  if (!Number.isFinite(checked)) return "접수 상태 확인 필요";
  if (checked > stamp(end, true)) return "접수 종료";
  if (!start) return "시작일 확인 필요";
  if (checked < stamp(start)) return "접수 예정";
  if ((!start.clock && checked <= stamp(start, true)) || (!end.clock && checked >= stamp(end))) return "접수 시각 미표기";
  return "접수 기간";
}

export function requestsNoticePeriod(question: string) {
  return /일정|신청\s*기간|접수\s*기간|언제\s*부터|시작.{0,8}(?:마감|종료)|시작일과|언제\s*신청|복학.{0,12}언제|(?:지금|아직).{0,12}(?:신청|접수)|접수\s*중/.test(question) &&
    !/맞(?:아|나요|는지)|사실|진짜|공지\s*검증/.test(question);
}

export function noticeTopicMatches(question: string, title: string) {
  if(!sameNamedInstitution(question,title))return false;
  const familyTopics = ["복학", "수강신청", "국가근로", "국가장학", "휴학", "졸업논문", "전과", "재입학"];
  const stripped = (value: string) => value.normalize("NFKC").replace(/[^가-힣A-Za-z0-9]/g, "");
  const compactQuestion = stripped(question);
  const compactTitle = stripped(title);
  const selected = familyTopics.filter(topic => compactQuestion.includes(topic));
  if (selected.length === 1) return compactTitle.includes(selected[0]);
  const terms = (question.match(/[가-힣]{2,}/g) ?? []).map(word => word.replace(/(?:에서|까지|인지|으로|이라|은|는|의|을|를|과|와|이|가)$/, ""))
    .filter(word => word.length >= 2 && !/^(?:남서울대(?:학교)?|공지|안내|신청|접수|기간|마감|시각|시간|일정|시작|종료|장학금|장학|사업|겨울방학|여름방학|이번|다음|아직|지금|최종|최신|알려줘|언제|있는지)$/.test(word));
  return terms.some(term => compactTitle.includes(term));
}

// Only align columns when one complete, ordered header and exactly two
// adjacent date ranges survive text extraction. Never assign a missing cell.
const groupHeader = /구\s*분\s+(재학생|복학생|재입학생)\s+((?:복학생|재입학생|재학생)(?:\s*[/·]\s*(?:복학생|재입학생|재학생))?)\s+신청\s*기간\s*[:：]?\s*/;
export function groupedApplicationPeriods(proof: Evidence, checkedAt: string) {
  if (proof.kind !== "official" || proof.extraction || proof.fileName) return undefined;
  const headers = [...proof.quote.matchAll(new RegExp(groupHeader,"g"))];
  if (!headers.length) return undefined;
  const [match] = headers;
  const labels = [match[1], match[2].replace(/\s/g,"")];
  const names = labels.flatMap(label => label.split(/[/·]/));
  if (headers.length !== 1 || new Set(names).size !== names.length) return [];
  const year = Number(academicScope(proof.title).year);
  if (!year) return [];
  const tail = proof.quote.slice(match.index + match[0].length, match.index + match[0].length + 180);
  const inserted: number[] = [];
  const expanded = tail.replace(/(?<![\d.])(\d{2})(?=\.\s*\d{1,2}\.\s*\d{1,2}(?!\d))/g, (_, yy, offset) => {
    inserted.push(offset + inserted.length * 2);
    return "20" + yy;
  });
  const marks = getDates(expanded);
  if (marks.length < 4 || marks[0].start !== 0 || expanded.slice(marks[1].end, marks[2].start).trim() ||
    (marks[4] && !expanded.slice(marks[3].end, marks[4].start).trim())) return [];
  const windows = [0,2].map(i => datedWindow(expanded, marks[i], marks[i+1]));
  const quote = match[0] + tail.slice(0, marks[3].end - 2 * inserted.filter(i => i < marks[3].end).length);
  const weekdays = [...expanded.slice(0,marks[3].end).matchAll(/\(\s*([일월화수목금토])(?:요일)?\s*\)/g)];
  const dates = windows.flatMap(w => w ? [w.start, w.value] : []);
  if (dates.length !== 4 || dates.some(d => Math.abs(d.year - year) > 1) ||
    (weekdays.length && (weekdays.length !== 4 || weekdays.some((m,i) => {
      const d = dates[i];
      return m[1] !== "일월화수목금토"[new Date(Date.UTC(d.year, d.month-1, d.day)).getUTCDay()];
    })))) return [];
  return windows.map((w,i) => ({ label:labels[i], schedule: {
    start:formatWithPrecision(w!.start), end:formatWithPrecision(w!.value),
    status:activeState(w!.start,w!.value,checkedAt), evidence:[{ ...proof, quote:quote.trim() }],
  } }));
}

function applicationWindows(proof: Evidence, question: string, before: boolean): Window[] {
  if (proof.kind !== "official" || !matchingScope(question, proof) || !noticeTopicMatches(question, proof.title)) return [];
  if (groupHeader.test(proof.quote)) return [];
  const changed = changedApplicationWindows(question, proof, before);
  if (changed) return changed;
  if (verifiedPdfField(proof)) {
    if (/수강\s*신청/.test(question) && /\d\s*학년|\d\s*차/.test(question)) return [];
    const dates = readPdfApplicationDates(proof.pdfOcrField);
    return dates?.start ? [{ start: dates.start, value: dates.end, evidence: proof }] : [];
  }
  if (proof.extraction === "ocr" && workStudyApplicationTitle(proof.title)) {
    const source = nsuImagePage(proof);
    if (source?.searchParams.get("menu_id") !== "189") return [];
    return (proof.ocrDeadlineLines ?? []).flatMap(quote => {
      const dates = studentApplicationImageRange(quote);
      return dates && proof.quote.includes(quote)
        ? [{ start: dates.start, value: dates.end, evidence: { ...proof, quote, ocrDeadlineLines: undefined } }]
        : [];
    });
  }
  const onlyOcr = proof.extraction === "ocr" ? imageDeadlines(question, proof) : undefined;
  if (onlyOcr && !onlyOcr.length) return [];
  const text = proof.quote;
  const marks = getDates(text);
  const grade = /(?<!\d)([1-6])\s*학년(?!도)/.exec(question)?.[1];
  const round = /(?<!\d)([1-9])\s*차/.exec(question)?.[1];
  if (/수강\s*신청/.test(question) && grade && round) {
    if (proof.extraction === "ocr") return [];
    const shortTerm = /\b(20\d{2})\s*[-.]\s*([12])(?=\s|학기)/.exec(proof.title);
    const target = academicScope(question);
    if (shortTerm && target.semester && shortTerm[2] !== target.semester) return [];
    return marks.flatMap((mark, index): Window[] => {
      const prefix = text.slice(0, mark.start);
      const stage = [...prefix.matchAll(/(?<!\d)([1-9])\s*차\s*(?:신청\s*)?기간/g)].at(-1);
      const row = /([1-6](?:\s*[,·]\s*[1-6])*)\s*학년(?:\([^)]{1,12}\))?\s*[:：]\s*$/.exec(prefix);
      const start = dateOf(mark);
      if (stage?.[1] !== round || /[￭■]/.test(prefix.slice(stage.index + stage[0].length)) ||
        !row?.[1].split(/\s*[,·]\s*/).includes(grade) || !start ||
        (target.year && String(start.year) !== target.year)) return [];
      const tail = text.slice(mark.end);
      const nextDay = /^\s*[~〜∼–—-]\s*다음\s*날\s*/.exec(tail);
      const clockMatch = nextDay && clockPattern.exec(tail.slice(nextDay[0].length));
      const relativeClock = clockMatch ? clockOf(clockMatch) : undefined;
      const next = marks[index + 1];
      const calendar = new Date(Date.UTC(start.year, start.month - 1, start.day + 1));
      const end = relativeClock ? {
        year: calendar.getUTCFullYear(), month: calendar.getUTCMonth() + 1, day: calendar.getUTCDate(), clock: relativeClock,
      } : next && range.test(text.slice(mark.end, next.start))
        ? dateOf({ ...next, year: next.year ?? start.year + Number(next.month < start.month) }) : undefined;
      if (!end || stamp(start) > stamp(end, true)) return [];
      const endOffset = relativeClock && nextDay && clockMatch ? mark.end + nextDay[0].length + clockMatch[0].length : next?.end;
      return [{ start, value: end, evidence: { ...proof, quote: text.slice(stage.index, endOffset).trim() } }];
    });
  }
  return marks.flatMap((start, index): Window[] => {
    const end = marks[index + 1];
    if (!end || !range.test(text.slice(start.end, end.start))) return [];
    const prefix = text.slice(Math.max(marks[index - 1]?.end ?? 0, start.start - 55), start.start);
    const anchor = [...prefix.matchAll(applicationLabel)].at(-1);
    if (!anchor || anchor.index === undefined || /등록\s*기간|휴학\s*연기/.test(anchor[0]) ||
      lastIndex(prefix, competingRole) > anchor.index ||
      (/복학/.test(question) && !/수강/.test(question) && /수강/.test(anchor[0])) ||
      (/수강/.test(question) && !/복학/.test(question) && /복학/.test(anchor[0]))) return [];
    const startDate = dateOf(start);
    const endDate = dateOf({ ...end, year: end.year ?? (start.year ? start.year + Number(end.month < start.month) : undefined) });
    if (!startDate || !endDate || stamp(startDate) > stamp(endDate, true)) return [];
    if (onlyOcr && !onlyOcr.some(row => dayKey(row.value) === dayKey(endDate) && row.value.clock === endDate.clock)) return [];
    const quote = text.slice(start.start - prefix.length + anchor.index, end.end).trim();
    return [{ start: startDate, value: endDate, evidence: { ...proof, quote, ocrDeadlineLines: undefined } }];
  });
}

export function groundNoticePeriod(question: string, evidence: Evidence[], checkedAt: string, before = asksOriginalPeriod(question)): NoticeSchedule | undefined {
  const windows = evidence.flatMap(proof => applicationWindows(proof, question, before));
  if (!windows.length) return undefined;
  const { current, revision } = revisedCandidates(windows, before);
  if (!current.length) return undefined;
  const periodKey = (row: Window) => dayKey(row.start) + "|" + dayKey(row.value);
  const unique = new Set(current.map(periodKey));
  const times = (role: "start" | "value") => new Set(current.flatMap(row => row[role].clock ? [row[role].clock] : []));
  if (unique.size !== 1 || times("start").size > 1 || times("value").size > 1) {
    const entries = [...new Map(current.map(row => [(row.evidence.publisherUrl ?? row.evidence.url) + "|" + row.evidence.quote, row.evidence])).values()];
    return { status: "서로 다른 기간이 확인됐어요. 대상이나 학기를 확인해 주세요.", evidence: entries.slice(0, 5) };
  }
  const schoolSite = (row: Window) => /^https:\/\/(?:www\.)?nsu\.ac\.kr\//.test(row.evidence.publisherUrl ?? row.evidence.url ?? "");
  const completeness = (row: Window) => Number(Boolean(row.start.clock)) + Number(Boolean(row.value.clock));
  const best = [...current].sort((a, b) => completeness(b) - completeness(a) || Number(schoolSite(b)) - Number(schoolSite(a)))[0];
  return {
    start: formatWithPrecision(best.start),
    end: formatWithPrecision(best.value),
    status: activeState(best.start, best.value, checkedAt),
    revision: revision ?? (best.version === "extension" ? "기간 연장 공지 반영" : best.version === "correction" ? "정정 공지 반영" : undefined),
    evidence: [best.evidence],
  };
}

export function groundNoticeDeadline(item: Pick<Claim, "label" | "claim">, input: string, evidence: Evidence[], onlyItem: boolean,
  before = asksOriginalPeriod(input)): Finding | undefined {
  if (!deadlineItem.test(item.label + " " + item.claim) && !(onlyItem && deadlineItem.test(input))) return undefined;
  const itemText = item.label + " " + item.claim;
  if(/근무|휴게|운영\s*시간|점심/.test(item.label)&&!/신청|접수|모집/.test(item.label))return;
  if(!onlyItem && !/마감|기한|언제까지/.test(item.label.replace(/\s/g,"")) &&
    /점심|근무|휴게|운영\s*시간|소요|장소|비용|금액|방법|조건|대상|인원|횟수/.test(item.label))return;
  const otherDeadline = /(?:가구원\s*동의|서류\s*제출|등록금\s*납부)\s*(?:마감|기한|은\s*언제까지)/;
  if (otherDeadline.test(itemText)) return { status: "unknown", reason: "별도 일정의 마감은 첨부나 공식 공고에서 직접 확인해 주세요." };
  const dates: Deadline[] = evidence.flatMap(proof => {
    if (proof.kind !== "official" || !matchingScope(input, proof)) return [];
    if (groupHeader.test(proof.quote)) return [];
    const changed = changedApplicationWindows(input, proof, before);
    if (changed) return changed;
    if (verifiedPdfField(proof)) {
      if (!noticeTopicMatches(input, proof.title) && (!URL.canParse(input) || new URL(input).href !== (proof.publisherUrl ?? proof.url))) return [];
      if (/수강\s*신청/.test(input + itemText) && /\d\s*학년|\d\s*차/.test(input + itemText)) return [];
      const range = readPdfApplicationDates(proof.pdfOcrField);
      return range ? [{ value: range.end, evidence: proof }] : [];
    }
    if (proof.extraction === "ocr") return imageDeadlines(input, proof);
    return extractDeadlines(proof.quote).flatMap(mark => {
      const value = dateOf(mark);
      return value ? [{ value, evidence: proof }] : [];
    });
  });
  if (!dates.length) {
    const ocr = evidence.some(proof => proof.extraction === "ocr");
    return { status: "unknown", reason: ocr ? "자동 인식한 자료에서 신청 마감을 확정하지 못했어요. 공식 원문을 확인해 주세요." : "공식 원문에서 해당 신청 마감일을 확인할 수 없어요." };
  }
  const { current: deadlines, revision } = revisedCandidates(dates, before);
  if (!deadlines.length) return { status: "unknown", reason: "공식 자료에서 변경 전 신청 마감을 확인할 수 없어요." };
  const days = new Set(deadlines.map(({ value }) => dayKey(value)));
  const clocks = new Set(deadlines.flatMap(({ value }) => value.clock ? [value.clock] : []));
  if (days.size !== 1 || clocks.size > 1) return { status: "conflict", reason: "공식 근거에서 서로 다른 신청 마감이 확인돼 날짜를 확정할 수 없어요.", evidence: deadlines.slice(0, 3).map(row => row.evidence) };
  const selected = deadlines.find(({ value }) => value.clock) ?? deadlines[0];
  const { value } = selected;
  const end = formatWithPrecision(value);
  const claims = extractDeadlines(input);
  const askedClock = /몇\s*시|마감(?:일|일시)?(?:과|와)?\s*(?:시각|시간)|시간까지/.test(input) || claims.some(claim => claim.clock);
  if (askedClock && !value.clock) return { status: "unknown", reason: "공식 공고에서 확인한 마감일은 " + format(value) + "이에요. 마감 시각은 확인할 수 없어요.", evidence: [selected.evidence], end };
  const expected = claims.length === 1 ? claims[0] : undefined;
  const contradicts = expected && ((expected.year && expected.year !== value.year) || expected.month !== value.month ||
    expected.day !== value.day || (expected.clock && expected.clock !== value.clock));
  return {
    status: contradicts ? "contradicted" : "supported",
    end,
    reason: verifiedPdfField(selected.evidence) ? "공식 PDF " + selected.evidence.page + "쪽에서 확인한 신청 마감은 " + format(value) +
      "입니다." + (value.clock ? "" : " 마감 시각은 확인되지 않았어요.")
      : selected.evidence.extraction === "ocr"
      ? "연장 공지 제목과 이미지에서 확인한 신청 마감은 " + format(value) + "입니다. 시각은 공식 이미지에서 두 번 읽어 대조했어요."
      : (revision || selected.version === "extension" || selected.version === "correction"
        ? "변경 공지에서 확인한 신청 마감일은 " : "공식 공고에서 확인한 신청 마감일은 ") + format(value) + "입니다." + (value.clock ? "" : " 마감 시각은 확인되지 않았어요."),
    evidence: [selected.evidence],
  };
}

export function imageScheduleSignature(line: string) {
  const dates = getDates(line.normalize("NFKC"));
  if (dates.length < 2 || !dates.at(-1)?.clock) return undefined;
  return JSON.stringify(dates.map(({ year, month, day, clock }) => [year, month, day, clock]));
}

// A misread weekday in parentheses must not affect recognition of the date or clock.
const posterWeekday = /^\s*(?:\(\s*[\p{L}\p{N}]{1,3}\s*\)\s*)?/u;

export function studentApplicationImageDates(text: string) {
  return getDates(text, posterWeekday).flatMap(mark => {
    const date = dateOf(mark);
    return date?.clock ? [{ ...mark, date, key: stamp(date) }] : [];
  });
}

export function studentApplicationImageRange(text: string) {
  const header = /신청\s*기간/.exec(text);
  if (!header) return undefined;
  const excerpt = text.slice(header.index, header.index + 180);
  const [start, end] = studentApplicationImageDates(excerpt);
  if (!start || !end || !/^[\s.]*[~〜∼–—-]\s*(?:학생\s*신청[\s.:：]*)?$/.test(excerpt.slice(start.end, end.start))) return undefined;
  const quote = excerpt.slice(0, end.end).trim();
  if (!/학생\s*신청/.test(quote) || /서류\s*제출|가구원\s*동의/.test(quote) || start.key >= end.key) return undefined;
  return { start: start.date, end: end.date, startKey: start.key, endKey: end.key, quote };
}

function nsuImagePage(proof: Evidence) {
  if (!proof.url || !proof.publisherUrl || !URL.canParse(proof.url) || !URL.canParse(proof.publisherUrl)) return undefined;
  const image = new URL(proof.url);
  const page = new URL(proof.publisherUrl);
  if (image.origin !== page.origin || !["https://www.nsu.ac.kr", "https://nsu.ac.kr"].includes(image.origin) ||
    image.pathname !== "/api/file/get" || !page.searchParams.has("board_content_id")) return undefined;
  return page;
}

function imageDeadlines(input: string, proof: Evidence): Deadline[] {
  const page = nsuImagePage(proof);
  if (!page || !proof.ocrDeadlineLines?.length) return [];
  const title = proof.title.normalize("NFKC");
  const extension = /(?:기간\s*)?연장\s*[:~〜∼–—]?\s*(.+)/.exec(title)?.[1];
  if (!extension) return [];
  const titleDate = getDates(extension).at(-1);
  const titleYear = titleDate?.year ?? Number(academicScope(title).year);
  if (!titleDate || !titleYear) return [];
  const topics = (input.match(/[가-힣]{3,}/g) ?? []).map(word => word.replace(/(?:에서|까지|이랑|인지|의|은|는|을|를|과|와)$/, ""))
    .filter(word => word.length >= 3 && !/마감|신청|공지|안내|알려|겨울방학|여름방학|남서울/.test(word));
  const direct = URL.canParse(input) && new URL(input).hostname.replace(/^www\./, "") === "nsu.ac.kr" &&
    new URL(input).searchParams.get("board_content_id") === page.searchParams.get("board_content_id");
  if (!direct && !topics.some(word => title.includes(word))) return [];
  if (/(?:여름|겨울)방학/.test(input) && !title.includes(input.match(/(?:여름|겨울)방학/)![0])) return [];
  const deadlines = extractDeadlines(proof.quote).flatMap(mark => dateOf(mark) ?? []);
  return proof.ocrDeadlineLines.flatMap(line => {
    const marks = getDates(line);
    const end = marks.at(-1);
    if (!end?.clock || !imageScheduleSignature(line) || !proof.quote.includes(line)) return [];
    const year = end.year ?? marks[0]?.year ?? titleYear;
    const value = { year, month: end.month, day: end.day, clock: end.clock };
    if (!valid(value) || year !== titleYear || value.month !== titleDate.month || value.day !== titleDate.day ||
      !deadlines.some(date => dayKey(date) === dayKey(value) && date.clock === value.clock)) return [];
    return [{ value, evidence: { ...proof, quote: line, ocrDeadlineLines: undefined } }];
  });
}
