import { campusAnswerSchema } from "./contracts.ts";
import type { CampusInfoResult, Evidence, NoticeInput } from "./contracts.ts";
import { admissionTypesIn, asksAdmissionGuideOverview, isAdmissionsQuestion, officialCampusUrl, rankAdmissionOutline, requestsThesisExamples } from "./campus-info-sources.ts";
import type { CampusInfoSources } from "./campus-info-sources.ts";
import type { CampusCatalog } from "./campus-catalog.ts";
import { checkRef, selectContext } from "./documents.ts";
import type { Passage } from "./documents.ts";
import { campusAnswer } from "./prompts.ts";
import type { Providers } from "./providers.ts";
import { admissionYear, earlyGraduationGpa } from "./graduation-cohort.ts";
import { requestsNoticePeriod } from "./notice-deadline.ts";
import { asksAdmissionOnlineSchedule } from "./admission-schedule.ts";
import { academicNoticeBundles, academicNoticeLabel, academicNoticeRequest } from "./academic-notices.ts";

const noticeWord = /(?:^|[^가-힣]|학사|장학|학교|학과|연장|정정)(?:공지|공고)(?=$|[^가-힣]|사항|문|글|를|가|은|는|의|에서|에|보고|마다|원문)/;

export function isNoticeRequest(input: NoticeInput) {
  if (input.kind !== "text" || input.attachment || input.verify) return true;
  if (isAdmissionsQuestion(input.text)) return false;
  return requestsNoticePeriod(input.text) || noticeWord.test(input.text) ||
    /사실\s*(?:여부|확인)|맞(?:아|나요|는지)|진짜|마감|언제|몇\s*시(?!간)|(?:학기|방학|복학|수강신청|신청|접수|모집|제출)\s*(?:일정|기간|일자)/.test(input.text);
}

export function privateGradeAnswer(input: NoticeInput, checkedAt = new Date().toISOString()): CampusInfoResult | undefined {
  if (input.kind !== "text" || input.attachment || input.verify ||
    !/(?:^|\s)(?:내|제|저의|나의|본인(?:의)?)\s/.test(input.text) ||
    !/성적표|평점|성적|취득\s*학점/.test(input.text) ||
    !/몇\s*(?:점|학점)|얼마(?:인지|야|예요)|확인해\s*줘|조회해\s*줘/.test(input.text)) return undefined;
  const title = "개인 성적 조회";
  return {
    kind: "campus-info", title, question: title, checkedAt, format: "overview", sections: [],
    notes: ["개인 평점은 이 앱에서 확인할 수 없어요. 남서울대 학생포털에 본인 계정으로 로그인해 성적을 확인해 주세요."],
    sources: [{ label: "남서울대 성적공시 안내", url: "https://nsu.ac.kr/?m1=page%25&menu_id=141%25" }],
  };
}

const numbersIn = (value: string) => (value.normalize("NFKC").replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "").match(/\d+/g) ?? [])
  .map(value => value.replace(/^0+(?=\d)/, ""));

const displayDate = (iso: string) => iso.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, "$1년 $2월 $3일");

export async function readLatestScopedNotices(
  campus: Pick<CampusCatalog, "latest">, input: NoticeInput, signal: AbortSignal,
  checkedAt = new Date().toISOString(),
): Promise<CampusInfoResult | undefined> {
  if (input.kind !== "text" || input.attachment || input.verify || /20\d{2}|[12]\s*학기/.test(input.text)) return undefined;
  const result = await campus.latest(input.text, signal);
  if (!result) return undefined;
  const posts = [...new Map((result.recentPosts ?? []).map(post => [post.url, post])).values()];
  const sections = posts.map(post => {
    const date = post.posted.match(/^\d{4}-\d{2}-\d{2}/)?.[0];
    const body = post.bundle?.passages.find(passage => passage.kind === "official" && !passage.extraction && !passage.page);
    const evidence: Evidence[] = body ? [{
      title: post.title, kind: "official", url: post.url, quote: body.text.slice(0, 160).trim(), postedAt: body.postedAt,
    }] : [];
    return { heading: post.title, text: [date ? "게시일 " + displayDate(date) : "", post.bodyRead ? "" : "본문 미확인"]
      .filter(Boolean).join(" · "), evidence };
  });
  return {
    kind: "campus-info", title: "최근 공지", question: input.text, checkedAt, scopeLabel: result.scope, format: "list",
    sections, sources: posts.map(post => ({ label: post.title, url: post.url })),
    notes: result.note ? [result.note] : [],
  };
}

function academicSourceExcerpts(question: string, topic: string, passages: Iterable<Passage>) {
  const words = [...new Set((question.match(/[가-힣]{2,}/g) ?? [])
    .map(word => word.replace(/(?:에서는|에서|이라면|에선|까지|에게|은|는|이|가|을|를|에)$/, ""))
    .filter(word => word.length >= 2 && word !== topic &&
      !/^(?:남서울대(?:학교)?|학년도|학기|학교|신청|가능해|필요한지도|있어도|안내|따르면|공지|공고|알려줘|언제|이번|지금|다음|지난)$/.test(word)))];
  const matches = [...passages].filter(row => row.kind === "official" && !row.extraction).flatMap(row => {
    const snippets = row.text.split(/\s*[※○●•◆]\s*|(?:^|\s)[가나다라마바사아자차카타파하]\.\s+|(?<=[가-힣][.!?])\s+/);
    return snippets.map(quote => ({ row, quote: quote.trim() })).filter(({ quote }) => quote.length >= 12 && quote.length <= 240)
      .map(entry => {
        const exact = words.filter(word => entry.quote.includes(word));
        const partial = words.filter(word => !exact.includes(word) && word.length >= 3 && entry.quote.includes(word.slice(0, 2)));
        return { ...entry, words: [...exact, ...partial], score: exact.length * 4 + partial.length };
      });
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score);
  const excerpts: typeof matches = [];
  const covered = new Set<string>();
  for (const entry of matches) {
    if (excerpts.length === 3) break;
    if (!entry.words.some(word => !covered.has(word))) continue;
    excerpts.push(entry);
    entry.words.forEach(word => covered.add(word));
  }
  if (!excerpts.length) return undefined;
  return {
    heading: "공식 공지의 관련 문구",
    text: excerpts.length === 1 ? excerpts[0].quote : excerpts.map(({ quote }) => "- " + quote).join("\n"),
    evidence: excerpts.map(({ row, quote }) => ({
      kind: "official" as const, title: row.title, url: row.url, publisherUrl: row.publisherUrl,
      fileName: row.fileName, page: row.page, postedAt: row.postedAt, modifiedAt: row.modifiedAt, quote,
    })),
  };
}

export async function runCampusInfo(
  sources: Pick<CampusInfoSources, "search">,
  providers: Pick<Providers, "ask">,
  question: string,
  signal: AbortSignal,
  checkedAt = new Date().toISOString(),
  notices?: Pick<CampusCatalog, "search">,
): Promise<CampusInfoResult> {
  const examples = requestsThesisExamples(question);
  const admission = isAdmissionsQuestion(question);
  const academic = !admission && !examples && notices ? academicNoticeRequest(question, checkedAt) : undefined;
  const official = academic && notices ? await notices.search(academic.query, signal) : undefined;
  const related = academic && official ? { bundles: academicNoticeBundles(official.bundles, academic), departments: [], missed: 0 } :
    await sources.search(question, signal);
  const bundles = academic || related.bundles.length ? related.bundles : !examples && !admission && notices
    ? (await notices.search(question, signal)).bundles : [];
  signal.throwIfAborted();
  const requestedTypes = admission ? admissionTypesIn(question) : [];
  const requestedYears = admission ? [...question.matchAll(/(20\d{2})\s*(?:학년도|년도)/g)].map(match => match[1]) : [];
  const currentSources = bundles.filter(bundle => {
    const types = admission ? admissionTypesIn(bundle.title) : [];
    if (requestedTypes.length && types.some(type => !requestedTypes.includes(type))) return false;
    const year = bundle.title.match(/(20\d{2})\s*학년도/)?.[1];
    return !requestedYears.length || !year || requestedYears.includes(year) || /입시\s*결과|입결|경쟁률/.test(question);
  });
  const answerSources = examples ? currentSources.map(bundle => ({
    ...bundle, passages: bundle.passages.filter(row => row.page || !bundle.links.some(link => /^https:\/\/drive\.google\.com\/file\/d\//.test(link.url))),
  })).filter(bundle => bundle.passages.length) : currentSources;
  const notes = [...new Set(currentSources.flatMap(bundle => bundle.notices))].slice(0, 3);
  const result: CampusInfoResult = {
    kind: "campus-info", title: question.slice(0, 72), checkedAt, question, format: examples ? "list" : "overview", sections: [], notes,
    sources: [...new Map(currentSources.flatMap(bundle => [
      { url: bundle.url, label: bundle.title },
      ...bundle.links.filter(link => /PDF 다운로드/.test(link.label) || /^https:\/\/drive\.google\.com\/file\/d\//.test(link.url))
        .map(link => ({ url: link.url, label: link.label })),
    ]).map(link => [link.url, link])).values()].slice(0, 9),
  };
  if (academic) {
    const label = academicNoticeLabel(academic, bundles[0]);
    if (label) result.scopeLabel = label;
    if (!bundles.length) {
      result.title = [label, academic.topic].filter(Boolean).join(" ");
      notes.unshift("해당하는 공식 공지를 찾지 못해 지금 적용되는 내용을 확인할 수 없어요.");
      const board = "https://www.nsu.ac.kr/?m1=page&menu_id=187";
      result.sources.push({ label: "남서울대 학사공지", url: board });
      return result;
    }
  }
  if (related.missed) notes.push("일부 공식 페이지에서 본문을 확인하지 못했어요.");
  if (currentSources.length < bundles.length) notes.push("질문에서 지정한 전형이나 모집연도와 다른 자료는 답변 근거에서 제외했어요.");
  const year = admissionYear(question);
  if (/졸업|교과\s*과정|이수/.test(question) && (year || related.departments.length)) {
    result.scopeLabel = [...related.departments, ...(year ? ["입학연도 " + year + "년"] : [])].join(" · ");
  }
  if (examples && !related.departments.length) {
    result.followUp = "어느 학과의 졸업논문이나 졸업작품을 찾으세요?";
    return result;
  }
  if (!answerSources.some(bundle => bundle.passages.length)) {
    notes.push(examples ? "읽을 수 있는 공식 자료에서 개별 제목을 확인하지 못했어요." : "공개 원문에서 질문에 답할 자료를 찾지 못했어요. 학과나 자료 이름을 덧붙이면 다시 찾아볼 수 있어요.");
    return result;
  }

  const items = answerSources.flatMap(bundle => bundle.passages);
  const guides = admission ? currentSources.filter(bundle => bundle.passages.some(row => row.board === "입학처 모집요강 목차")) : [];
  const overview = guides.length > 0 && asksAdmissionGuideOverview(question);
  const onlineSchedule = guides.length > 0 && asksAdmissionOnlineSchedule(question);
  if (guides.length) {
    result.guidePages = guides.flatMap(bundle => {
      const pdf = Boolean(bundle.admissionPdfUrl && officialCampusUrl(bundle.admissionPdfUrl));
      return rankAdmissionOutline(bundle, question).slice(0, 4).map(({ heading, page }) => ({
        title: guides.length === 1 ? heading : bundle.title + " · " + heading, page, pdf,
        url: pdf ? bundle.admissionPdfUrl! : bundle.url,
      }));
    }).slice(0, 8);
  }

  if (overview || onlineSchedule) {
    result.title = onlineSchedule ? "인터넷 원서접수 일정" : guides.length === 1 ? guides[0].title : "공식 모집요강";
    result.format = "schedule";
    const rows = guides.flatMap(bundle => bundle.passages).filter(row => row.kind === "official" && row.admissionOnlineDates &&
      row.externalPdf && row.page && officialCampusUrl(row.url ?? ""));
    if (guides.length === 1 && rows.length === 1 && rows[0].admissionOnlineDates) {
      const { admissionOnlineDates: dates, title, url, publisherUrl, fileName, page, text } = rows[0];
      const evidence: Evidence[] = [{ kind: "official", title, url, publisherUrl, fileName, page, quote: text,
        externalPdf: true, extraction: "ocr" }];
      result.scopeLabel = title;
      result.sections = [
        { heading: "접수 시작일", text: displayDate(dates.start), evidence },
        { heading: "접수 마감", text: displayDate(dates.end) + " " + dates.clock, evidence },
      ];
      return result;
    }
    notes.push("원서접수 날짜와 시각을 확정하지 못했어요. 모집요강의 전형일정에서 확인해 주세요.");
    return result;
  }
  const early = earlyGraduationGpa(question, items);
  if (early && !/절차|방법|서류|기한|신청\s*기간/.test(question)) {
    result.title = "조기졸업 평점평균 기준";
    result.sections = early.sections;
    result.format = "list";
    result.followUp = early.followUp;
    notes.push("학교가 공개한 조기졸업 요건 중 입학연도에 따른 평점평균 기준입니다.");
    return result;
  }
  const readable = answerSources.map(bundle => ({ ...bundle,
    passages: bundle.passages.filter(row => !row.extraction && row.board !== "입학처 모집요강 목차"),
  }));
  if (!readable.some(bundle => bundle.passages.length)) {
    if (guides.length === 1) result.title = guides[0].title;
    if (!guides.length || !/모집\s*(?:학년도|연도)|몇\s*학년도/.test(question)) {
      notes.push(guides.length ? "질문하신 세부 내용은 확정하지 못했어요. 아래에서 모집요강 원문을 확인할 수 있어요." :
        "읽을 수 있는 공식 본문에서 답변 근거를 찾지 못했어요.");
    }
    return result;
  }

  const context = selectContext(readable, [], question, 15, "");
  const output = await providers.ask(campusAnswer({
    question, checkedAt, academicTerm: academic ? result.scopeLabel : undefined,
    departments: related.departments, admissionYear: year, passages: context.data.passages,
  }), campusAnswerSchema, signal, 2600);
  result.title = output.title;
  result.format = output.format;
  result.sections = output.sections.flatMap(section => {
    const evidence = section.refs.flatMap(ref => {
      const verified = checkRef(ref, context.passages);
      return verified?.kind === "official" && !verified.extraction &&
        (officialCampusUrl(verified.publisherUrl ?? "") || officialCampusUrl(verified.url ?? "")) ? [verified] : [];
    });
    if (!evidence.length) return [];
    const anchoredNumbers = new Set(evidence.flatMap(proof => numbersIn(proof.quote)));
    if (numbersIn(section.heading + " " + section.text).some(value => !anchoredNumbers.has(value))) return [];
    return [{ heading: section.heading, text: section.text, evidence }];
  });
  result.followUp = output.followUp || undefined;
  if (/졸업|이수/.test(question) && /내가|나도|제가|우리\s*과|내\s*기준|제\s*기준|졸업\s*가능/.test(question)) {
    result.followUp = !related.departments.length ? "어느 학과 기준으로 확인할까요?" :
      !year ? "몇 년도에 입학하셨나요? 입학연도에 적용되는 기준을 확인할게요." : result.followUp;
  }
  if (!result.sections.length) {
    const excerpts = academic ? academicSourceExcerpts(question, academic.topic, context.passages.values()) : undefined;
    if (academic && excerpts) {
      result.title = [result.scopeLabel, academic.topic + " 안내"].filter(Boolean).join(" ");
      result.format = "overview";
      result.sections = [excerpts];
    } else notes.push("공식 자료에서 인용으로 확인된 답변을 만들지 못했어요.");
  } else if (result.sections.length < output.sections.length) notes.push("원문에서 확인되지 않은 답변 항목은 보류했어요.");
  return result;
}
