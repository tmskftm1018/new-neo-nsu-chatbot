import type { Claim, Evidence, NoticeSchedule, Status } from "./contracts.ts";

type DateMark = { year?: number; month: number; day: number; clock?: string; start: number; end: number };
type DateValue = { year: number; month: number; day: number; clock?: string };
type Deadline = { value: DateValue; evidence: Evidence };
type Finding = { status: Status; reason: string; evidence?: Evidence[] };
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

function clockOf(time: RegExpExecArray) {
  const hour = Number(time[2]);
  const minute = Number(time[3] ?? time[4] ?? 0);
  if (minute > 59 || (time[1] ? hour < 1 || hour > 12 : hour > 23)) return undefined;
  const hours = time[1] ? hour % 12 + (time[1] === "오후" ? 12 : 0) : hour;
  return String(hours).padStart(2, "0") + ":" + String(minute).padStart(2, "0");
}

function getDates(text: string) {
  return [...text.matchAll(datePattern)].flatMap((match): DateMark[] => {
    const end = match.index + match[0].length;
    const skip = weekday.exec(text.slice(end))?.[0].length ?? 0;
    const time = clockPattern.exec(text.slice(end + skip));
    const clock = time ? clockOf(time) : undefined;
    if (time && !clock) return [];
    return [{
      year: match[1] ? Number(match[1]) : undefined, month: Number(match[2]), day: Number(match[3]),
      clock,
      start: match.index, end: end + skip + (time?.[0].length ?? 0),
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
const stamp = (value: DateValue, end = false) => Date.parse(
  [value.year, String(value.month).padStart(2, "0"), String(value.day).padStart(2, "0")].join("-") +
  "T" + (value.clock ? value.clock + ":00" : end ? "23:59:59.999" : "00:00:00") + "+09:00",
);

const revisionTitle = /기간\s*연장|연장|일정\s*(?:정정|변경)|정정|수정/;
const revisionMark = /[\[［(（][^\]］)）]*(?:연장|정정|변경|수정)[^\]］)）]*[\]］)）]|(?:\s*[-:]\s*)?(?:기간\s*연장|일정\s*(?:변경|정정)|정정|수정)(?:\s*[:~〜∼]\s*.*)?$/g;
function noticeFamily(proof: Evidence) {
  const address = proof.publisherUrl ?? proof.url;
  if (!address || !URL.canParse(address)) return "";
  const url = new URL(address);
  const board = url.searchParams.get("menu_id");
  if (url.protocol !== "https:" || !(url.hostname === "nsu.ac.kr" || url.hostname.endsWith(".nsu.ac.kr")) ||
    !board || !url.searchParams.has("board_content_id")) return "";
  const title = proof.title.normalize("NFKC");
  const scope = academicScope(title);
  const original = title.replace(revisionMark, "");
  const name = (scope.semester ? original.replace(yk, "") : original).replace(/[^\p{L}\p{N}]/gu, "");
  return scope.year && name.length >= 4 ? [url.hostname.replace(/^www\./, ""), board, scope.year, scope.semester, name].join("|") : "";
}

function postingTime(proof: Evidence) {
  const date = proof.postedAt;
  if (!date) return NaN;
  return Date.parse(date.includes("T") ? date : date.replace(" ", "T") + "+09:00");
}

function revisedCandidates<T extends Deadline>(candidates: T[], question: string) {
  if (/(?:당초|원래|연장\s*전|정정\s*전).{0,10}(?:기간|마감|일정)/.test(question)) return { current: candidates, revision: undefined };
  const removed = new Set<T>();
  let revision: string | undefined;
  for (const newer of candidates) {
    const title = newer.evidence.title;
    const family = noticeFamily(newer.evidence);
    if (!family || !revisionTitle.test(title) || !Number.isFinite(postingTime(newer.evidence))) continue;
    const related = candidates.filter(older => older !== newer && noticeFamily(older.evidence) === family &&
      (older.evidence.publisherUrl ?? older.evidence.url) !== (newer.evidence.publisherUrl ?? newer.evidence.url) &&
      postingTime(newer.evidence) > postingTime(older.evidence));
    for (const older of related) {
      if (/연장/.test(title)) {
        const laterDay = stamp({ ...newer.value, clock: undefined }) > stamp({ ...older.value, clock: undefined });
        const laterClock = dayKey(newer.value) === dayKey(older.value) && newer.value.clock && older.value.clock && newer.value.clock > older.value.clock;
        if (!laterDay && !laterClock) continue;
      }
      removed.add(older);
      revision = /연장/.test(title) ? "기간 연장 공지 반영" : "정정 공지 반영";
    }
  }
  return { current: candidates.filter(candidate => !removed.has(candidate)), revision };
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

function applicationWindows(proof: Evidence, question: string): Window[] {
  if (proof.kind !== "official" || !matchingScope(question, proof) || !noticeTopicMatches(question, proof.title)) return [];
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
    const anchor = [...prefix.matchAll(/복학\s*신청\s*기간|수강\s*(?:신청|정정)\s*기간|휴학\s*연기|등록\s*기간|신청\s*기간|접수\s*기간|모집\s*기간|지원\s*기간|신청\s*일정|접수\s*일정/g)].at(-1);
    if (!anchor || anchor.index === undefined || /등록\s*기간|휴학\s*연기/.test(anchor[0]) ||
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

export function groundNoticePeriod(question: string, evidence: Evidence[], checkedAt: string): NoticeSchedule | undefined {
  const windows = evidence.flatMap(proof => applicationWindows(proof, question));
  if (!windows.length) return undefined;
  const { current, revision } = revisedCandidates(windows, question);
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
    start: format(best.start) + (best.start.clock ? "" : " · 시각 미표기"),
    end: format(best.value) + (best.value.clock ? "" : " · 시각 미표기"),
    status: activeState(best.start, best.value, checkedAt),
    revision,
    evidence: [best.evidence],
  };
}

export function groundNoticeDeadline(item: Pick<Claim, "label" | "claim">, input: string, evidence: Evidence[], onlyItem: boolean): Finding | undefined {
  if (!deadlineItem.test(item.label + " " + item.claim) && !(onlyItem && deadlineItem.test(input))) return undefined;
  const itemText = item.label + " " + item.claim;
  const otherDeadline = /(?:가구원\s*동의|서류\s*제출|등록금\s*납부)\s*(?:마감|기한|은\s*언제까지)/;
  if (otherDeadline.test(itemText)) return { status: "unknown", reason: "별도 일정의 마감은 첨부나 공식 공고에서 직접 확인해 주세요." };
  const dates: Deadline[] = evidence.flatMap(proof => {
    if (proof.kind !== "official" || !matchingScope(input, proof)) return [];
    if (proof.extraction === "ocr") return imageDeadlines(input, proof);
    return extractDeadlines(proof.quote).flatMap(mark => {
      const value = dateOf(mark);
      return value ? [{ value, evidence: proof }] : [];
    });
  });
  if (!dates.length) {
    const ocr = evidence.some(proof => proof.extraction === "ocr");
    return { status: "unknown", reason: ocr ? "이미지에서 자동 인식한 날짜예요. 공식 이미지 원본에서 신청 마감을 확인해 주세요." : "공식 원문에서 해당 신청 마감일을 확인할 수 없어요." };
  }
  const { current: deadlines, revision } = revisedCandidates(dates, input);
  const days = new Set(deadlines.map(({ value }) => dayKey(value)));
  const clocks = new Set(deadlines.flatMap(({ value }) => value.clock ? [value.clock] : []));
  if (days.size !== 1 || clocks.size > 1) return { status: "conflict", reason: "공식 근거에서 서로 다른 신청 마감이 확인돼 날짜를 확정할 수 없어요.", evidence: deadlines.slice(0, 3).map(row => row.evidence) };
  const selected = deadlines.find(({ value }) => value.clock) ?? deadlines[0];
  const { value } = selected;
  const claims = extractDeadlines(input);
  const askedClock = /몇\s*시|마감(?:일|일시)?(?:과|와)?\s*(?:시각|시간)|시간까지/.test(input) || claims.some(claim => claim.clock);
  if (askedClock && !value.clock) return { status: "unknown", reason: "공식 공고에서 확인한 마감일은 " + format(value) + "이에요. 마감 시각은 확인할 수 없어요.", evidence: [selected.evidence] };
  const expected = claims.length === 1 ? claims[0] : undefined;
  const contradicts = expected && ((expected.year && expected.year !== value.year) || expected.month !== value.month ||
    expected.day !== value.day || (expected.clock && expected.clock !== value.clock));
  return {
    status: contradicts ? "contradicted" : "supported",
    reason: selected.evidence.extraction === "ocr"
      ? "연장 공지 제목과 이미지에서 확인한 신청 마감은 " + format(value) + "입니다. 시각은 공식 이미지에서 두 번 읽어 대조했어요."
      : (revision ? revision + " 후 신청 마감일은 " : "공식 공고에서 확인한 신청 마감일은 ") + format(value) + "입니다." + (value.clock ? "" : " 마감 시각은 확인되지 않았어요."),
    evidence: [selected.evidence],
  };
}

export function imageScheduleSignature(line: string) {
  const dates = getDates(line.normalize("NFKC"));
  if (dates.length < 2 || !dates.at(-1)?.clock) return undefined;
  return JSON.stringify(dates.map(({ year, month, day, clock }) => [year, month, day, clock]));
}

function imageDeadlines(input: string, proof: Evidence): Deadline[] {
  if (!proof.ocrDeadlineLines?.length || !proof.url || !proof.publisherUrl) return [];
  const image = new URL(proof.url);
  const page = new URL(proof.publisherUrl);
  if (image.origin !== page.origin || !["https://www.nsu.ac.kr", "https://nsu.ac.kr"].includes(image.origin) ||
    image.pathname !== "/api/file/get" || !page.searchParams.has("board_content_id")) return [];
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
