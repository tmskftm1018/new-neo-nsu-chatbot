import type { Bundle } from "./documents.ts";
import { noticeLocation } from "./nsu-source.ts";

const topics = /수강\s*(?:신청|정정|철회)|수강\s*과목\s*철회|재입학|복수\s*전공|부\s*전공|등록금|복학|휴학(?!생)|전과/g;
const namedTerm = /(?<!\d)(20\d{2})\s*(?:학년도|년도|년)?\s*[-.]?\s*([12])\s*학기/g;
const shortTerm = /(?<!\d)(20\d{2})\s*-\s*([12])(?!\d)\s*(?=(?:수강|재입학|복수|부전공|등록금|복학|휴학|전과|국가\s*근로))/g;
const semestersIn = (text: string) => [...new Set([...text.matchAll(/(?<!\d)([12])\s*학기/g)]
  .filter(term => !/\d+\s*학년\s*$/.test(text.slice(0, term.index))).map(term => term[1]))];
const schoolDate = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "numeric", timeZone: "Asia/Seoul" });

export function academicTerm(text: string, acceptShortTitle = false) {
  const terms = [...text.matchAll(namedTerm)];
  if (!terms.length && acceptShortTitle) terms.push(...text.matchAll(shortTerm));
  const match = terms[0];
  if (!match || terms.some(term => term[1] !== match[1] || term[2] !== match[2]) ||
    semestersIn(text).some(semester => semester !== match[2])) return undefined;
  return { year: match[1], semester: match[2] };
}

export function moveTerm(term: { year: string; semester: string }, offset: number) {
  const value = Number(term.year) * 2 + Number(term.semester) - 1 + offset;
  return { year: String(Math.floor(value / 2)), semester: String(value % 2 + 1) };
}

export function currentAcademicTerm(checked: number) {
  const date = schoolDate.formatToParts(checked);
  const year = Number(date.find(part => part.type === "year")?.value);
  const month = Number(date.find(part => part.type === "month")?.value);
  return { year: String(year - Number(month <= 2)), semester: month >= 3 && month <= 8 ? "1" : "2" };
}

// "올해" refers to the calendar year even in January and February. "이번 학기"
// still uses the university year. Keep explicit numeric years authoritative.
export function resolveRelativeYear(text:string, checkedAt:string) {
  if (/20\d{2}/.test(text) || !Number.isFinite(Date.parse(checkedAt))) return text;
  const offsets:Record<string,number> = {재작년:-2,작년:-1,지난해:-1,올해:0,금년:0,내년:1,내후년:2};
  const year = Number(schoolDate.formatToParts(Date.parse(checkedAt)).find(part=>part.type==="year")?.value);
  return text.replace(/재작년|작년|지난해|올해|금년|내년|내후년/g, word => (year+offsets[word])+"년");
}

export function academicNoticeRequest(text: string, checkedAt = new Date().toISOString(), topicOverride?: "복학" | "복수전공") {
  if (/대학원|석사|박사|계절학기/.test(text) || (!topicOverride && /학과(?!사무실)|학부(?!생)/.test(text))) return undefined;
  text = resolveRelativeYear(text,checkedAt);
  const term = academicTerm(text, true);
  const mentioned = topicOverride ? [topicOverride] : [...new Set((text.match(topics) ?? []).map(topic => topic.replace(/\s/g, "")))];
  const semesters = semestersIn(text);
  const years = [...new Set(text.match(/(?<!\d)20\d{2}(?!\d)/g) ?? [])];
  if (mentioned.length !== 1 || semesters.length > 1 || years.length > 1) return undefined;
  const topic = mentioned[0];
  const explicitOffset = /지난\s*학기|저번\s*학기|직전\s*학기/.test(text) ? -1 :
    /다음\s*학기|다가오는\s*학기/.test(text) ? 1 :
      /이번\s*학기|현재\s*학기|금학기/.test(text) || (topic !== "복학" && /지금|현재/.test(text)) ? 0 : undefined;
  if (!topicOverride && !term && explicitOffset === undefined && !semesters.length && !years.length &&
    !/신청|절차|언제|마감|일정|기간|공지|최근|최신|요즘|가능|하려|할 수|얼마|납부/.test(text) &&
    (topic !== "복학" || /뭐야|무슨\s*뜻|뜻이|정의|의미/.test(text))) return undefined;

  const checked = Date.parse(checkedAt);
  if (!Number.isFinite(checked)) return undefined;
  const current = currentAcademicTerm(checked);
  const offset = explicitOffset ?? (topic === "복학" && !semesters.length && !years.length &&
    !/가장\s*최근|최근에\s*올라온|최신\s*공지/.test(text) ? 1 : undefined);
  let target = term;
  if (!target && offset !== undefined && !years.length) {
    target = moveTerm(current, offset);
    if (semesters[0] && semesters[0] !== target.semester) target = moveTerm(target, offset < 0 ? -1 : 1);
  }
  if (!target && !years.length && semesters[0]) target = current.semester === semesters[0] ? current : moveTerm(current, 1);
  const year = target?.year ?? years[0];
  const semester = target?.semester ?? semesters[0];
  const label = [year && year + "학년도", semester && semester + "학기"].filter(Boolean).join(" ");
  return { year, semester, topic, label, query: [topic, label].filter(Boolean).join(" "), checked };
}

type AcademicRequest = NonNullable<ReturnType<typeof academicNoticeRequest>>;

// A reference to a student group ("복학생", "재입학생") is not another task.
export function applicationTopics(question: string) {
  const plain = question.replace(/(?:복학|재입학|휴학)\s*(?:생|예정자)/g, "");
  return [...new Set((plain.match(topics) ?? []).map(topic => topic.replace(/\s/g, "")))];
}

export function relatedAcademicNoticeRequests(text: string, checkedAt: string): AcademicRequest[] {
  const term = academicTerm(text, true);
  const mentions = (text.match(topics) ?? []).map(topic => topic.replace(/\s/g, ""));
  const subjects = [...new Set(mentions)];
  if (!term || subjects.length !== 2 || /대학원|석사|박사|계절학기/.test(text)) return [];
  const repeated = subjects.filter(topic => mentions.filter(item => item === topic).length > 1);
  const topicsToSearch = repeated.length === 1 ? repeated : subjects;
  return topicsToSearch.flatMap(topic => academicNoticeRequest(`${term.year}학년도 ${term.semester}학기 ${topic}`, checkedAt) ?? []);
}

export function sameAcademicNoticeTitle(title: string, request: AcademicRequest) {
  const term = academicTerm(title, true);
  const titleText = title.replace(/\([^)]*\)|（[^）]*）/g, "").replace(/복학(?:예정자|생)/g, "");
  const titleTopics = (titleText.match(topics) ?? []).map(topic => topic.replace(/\s/g, ""));
  const mainTopic = titleTopics[0];
  return Boolean(term && (!request.year || term.year === request.year) && (!request.semester || term.semester === request.semester) &&
    !/생활관|기숙사/.test(title) &&
    (mainTopic === request.topic || (mainTopic === "복수전공" && request.topic === "부전공" && titleTopics.includes("부전공"))));
}

export function sameAcademicNotice(bundle: Bundle, request: AcademicRequest) {
  const location = noticeLocation(bundle.url);
  if (!location || location.board.host !== "www.nsu.ac.kr") return false;
  const posted = bundle.passages.find(passage => passage.postedAt)?.postedAt;
  const published = posted ? Date.parse(posted.includes("T") ? posted : posted.replace(" ", "T") + "+09:00") : NaN;
  return sameAcademicNoticeTitle(bundle.title, request) && (!Number.isFinite(published) || published <= request.checked);
}

export function academicNoticeBundles(bundles: Bundle[], request: AcademicRequest) {
  const matches = bundles.filter(bundle => sameAcademicNotice(bundle, request));
  const order = (bundle: Bundle) => {
    const term = academicTerm(bundle.title, true)!;
    return Number(term.year) * 2 + Number(term.semester);
  };
  const latest = Math.max(...matches.map(order));
  return matches.filter(bundle => order(bundle) === latest);
}

export function academicNoticeLabel(request: AcademicRequest, bundle?: Bundle) {
  const term = bundle ? academicTerm(bundle.title, true) : undefined;
  return term ? `${term.year}학년도 ${term.semester}학기` : request.label;
}

const summerTerm = /하계|여름\s*방학/;
const winterTerm = /동계|겨울\s*방학/;
const seasonalCourse = /계절\s*학기/;
const exchangeCourses = /학점\s*교류|타\s*대학/;

export function seasonalNoticeRequest(text: string, checkedAt = new Date().toISOString()) {
  text = resolveRelativeYear(text,checkedAt);
  if (!seasonalCourse.test(text) && !exchangeCourses.test(text)) return undefined;
  const summer = summerTerm.test(text);
  if (summer === winterTerm.test(text)) return undefined;
  const years = [...new Set(text.match(/(?<!\d)20\d{2}(?!\d)/g) ?? [])];
  if (years.length > 1) return undefined;
  const year = years[0];
  const exchange = exchangeCourses.test(text);
  const keyword = exchange ? "학점교류" : "계절학기";
  const label = [year && year + "학년도", summer ? "하계 계절학기" : "동계 계절학기"].filter(Boolean).join(" ");
  const campusOnly = !exchange && /교내|본교|본대학|자교/.test(text);
  return { year, summer, exchange, campusOnly, keyword, label, query: label + (exchange ? " 학점교류" : "") };
}

export function sameSeasonalNoticeTitle(title: string, request: NonNullable<ReturnType<typeof seasonalNoticeRequest>>) {
  return seasonalCourse.test(title) && summerTerm.test(title) === request.summer &&
    winterTerm.test(title) !== request.summer &&
    (!request.year || title.match(/(?<!\d)20\d{2}(?!\d)/)?.[0] === request.year) &&
    (!request.exchange || exchangeCourses.test(title)) && (!request.campusOnly || !exchangeCourses.test(title));
}
