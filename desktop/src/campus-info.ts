import {storedGuideTopic} from "./campus-guide-cache.ts";
import { noticeScopeGuard, sameNamedInstitution } from "./notice-scope.ts";
import { eventSearch,extractEventFacts } from "./event-facts.ts";
import { selectArticleRows } from "./article-rows.ts";
import { certificateGuide } from "./certificate-guide.ts";
import {pairedValues} from "./paired-values.ts";
import {applicationFocus} from "./application-focus.ts";
import {covers} from "./agency-policy.ts";
import {completeLabelled,checkedRefs,clarification,conflictingProofs,orderAndCheck,reviewText,sameTerm} from "./answer-review.ts";
import type { Investigation } from "./investigation.ts";
import { namedNoticeFields } from "./application-brief.ts";
import { weekdayServiceHours, weekdayServiceQuestion } from "./service-hours.ts";
import { planQuestion } from "./question-plan.ts";
import { groundedText, requestedFields, fieldAnswered } from "./evidence-checks.ts";
import { campusAnswerSchema } from "./contracts.ts";
import type { CampusInfoResult, Evidence, NoticeInput } from "./contracts.ts";
import { admissionArchiveScope, admissionPublicationAnswer, archivedAdmissionNotices } from "./admission-publication.ts";
import { admissionTypesIn, asksAdmissionGuideOverview, isAdmissionsQuestion, officialCampusUrl, rankAdmissionOutline, requestsThesisExamples } from "./campus-info-sources.ts";
import type { CampusInfoSources } from "./campus-info-sources.ts";
import type { CampusCatalog } from "./campus-catalog.ts";
import { checkRef, researchContext } from "./documents.ts";
import type { Bundle, Passage } from "./documents.ts";
import { campusAnswer } from "./prompts.ts";
import type { Providers } from "./providers.ts";
import { ModelUnavailableError } from "./providers.ts";
import { admissionYear, earlyGraduationGpa } from "./graduation-cohort.ts";
import { noticeTopicMatches, requestsNoticePeriod } from "./notice-deadline.ts";
import { admissionDocumentMethods, asksAdmissionOnlineSchedule, firstSelectionEvents } from "./admission-schedule.ts";
import { academicNoticeBundles, academicNoticeLabel, academicNoticeRequest, academicTerm, relatedAcademicNoticeRequests, sameAcademicNoticeTitle, seasonalNoticeRequest, sameSeasonalNoticeTitle } from "./academic-notices.ts";
import { campusPostingTime } from "./campus-dates.ts";
import { scannedEligibility } from "./scanned-notice.ts";
import { answerCampusRule, campusRuleRequest } from "./campus-rules.ts";

const noticeWord = /(?:^|[^가-힣]|학사|장학|학교|학과|연장|정정)(?:공지|공고)(?=$|[^가-힣]|사항|문|글|를|가|은|는|의|에서|에|보고|마다|원문)/;

export function isNoticeRequest(input: NoticeInput) {
  if (input.kind !== "text" || input.attachment || input.verify) return true;
  if (campusRuleRequest(input.text) || isAdmissionsQuestion(input.text) || weekdayServiceQuestion(input.text)) return false;
  if (!noticeWord.test(input.text) && !/마감|신청|모집|접수|제출/.test(input.text) &&
    /운영\s*시간|이용\s*시간|업무\s*시간|개방\s*시간|문을?\s*(?:열|닫)|개관|폐관|휴무|(?:센터|사무실|도서관|식당).{0,30}몇\s*시/.test(input.text)) return false;
  return requestsNoticePeriod(input.text) || noticeWord.test(input.text) ||
    /사실\s*(?:여부|확인)|맞(?:아|나요|는지)|진짜|마감|언제|몇\s*시(?!간)|(?:학기|방학|복학|수강신청|신청|접수|모집|제출)\s*(?:일정|기간|일자)/.test(input.text);
}

export function privateGradeAnswer(input: NoticeInput, checkedAt = new Date().toISOString()): CampusInfoResult | undefined {
  if (input.kind !== "text" || input.attachment || input.verify ||
    !/(?:^|\s)(?:내|제|저의|나의|본인(?:의)?)(?:\s|(?=성적|평점|취득))/.test(input.text) ||
    !/성적표|평점|성적|취득\s*학점/.test(input.text) ||
    !/몇\s*(?:점|학점)|얼마(?:인지|야|예요)|확인해\s*줘|조회해\s*줘/.test(input.text)) return undefined;
  const title = "개인 성적 조회";
  return {
    kind: "campus-info", title, question: title, checkedAt, format: "overview", sections: [],
    notes: ["개인 평점은 이 앱에서 확인할 수 없어요. 남서울대 학생포털에 본인 계정으로 로그인해 성적을 확인해 주세요."],
    sources: [{ label: "남서울대 성적공시 안내", url: "https://nsu.ac.kr/?m1=page%25&menu_id=141%25" }],
  };
}

export function privateCampusRecordAnswer(input: NoticeInput, checkedAt = new Date().toISOString()): CampusInfoResult | undefined {
  const grade = privateGradeAnswer(input, checkedAt);
  if (grade) return grade;
  const text = input.text;
  if (input.kind !== "text" || input.attachment || input.verify ||
    !/(?:^|\s)(?:내가|제가|내|제|저의|나의|본인(?:의)?)(?:\s|(?=상담|도서관|기숙사|생활관))|예약\s*내역/.test(text)) return undefined;
  if (/상담\s*센터|심리\s*상담/.test(text) && /예약/.test(text) &&
    /날짜|일정|몇\s*시|언제|상담사|확인|조회/.test(text) && !/예약\s*(?:방법|절차)|어떻게\s*예약/.test(text)) {
    const title = "개인 상담 예약 조회";
    return {
      kind: "campus-info", title, question: title, checkedAt, format: "overview", sections: [],
      notes: ["개인 상담 예약과 담당 상담사는 앱에서 확인할 수 없어요. 남서울대 학생통합상담센터에서 본인 예약을 확인해 주세요."],
      sources: [{ label: "남서울대 학생통합상담센터 이용 안내", url: "https://studentlife.nsu.ac.kr/user/content/content0103.do" }],
    };
  }
  // Account-specific records are never available through the public catalogue.
  if (/(신청|접수|민원|포털|포탈|학적|증명서)/.test(text) &&
      /처리\s*(?:상태|내역|결과)|승인\s*(?:여부|됐|되었|확인)|접수\s*(?:됐|되었)|신청\s*내역/.test(text) &&
      !/확인\s*(?:경로|방법|하는)|어디서|어떻게/.test(text)) {
    const title="개인 신청 결과 조회";
    return {kind:"campus-info",title,question:title,checkedAt,format:"overview",sections:[],
      notes:["개인 신청·승인 상태는 이 앱에서 확인할 수 없어요. 남서울대 포털에 본인 계정으로 로그인해 신청 내역을 확인해 주세요."],
      sources:[{label:"남서울대 통합로그인",url:"https://sso.nsu.ac.kr/"}]};
  }
  const dormitory = /기숙사|생활관|엘림/.test(text) && /(?:합격|선발)(?:했|됐|되었|인지|\s*여부)|떨어졌/.test(text);
  const library = /도서관|대출조회/.test(text) && /대출|반납/.test(text) && /지금|현재|몇\s*권|확인해|조회해/.test(text) &&
    /계정|대출조회|지금\s*(?:반납|빌린|대출)|반납\s*안/.test(text);
  if (!dormitory && !library) return undefined;
  const title = dormitory ? "개인 생활관 합격 조회" : "개인 도서 대출 조회";
  return {
    kind: "campus-info", title, question: title, checkedAt, format: "overview", sections: [],
    notes: [dormitory ? "개인 합격 여부는 이 앱에서 확인할 수 없어요. 남서울대 포털에 로그인해 생활관 입사 결과를 확인해 주세요." :
      "개인 대출 현황은 이 앱에서 확인할 수 없어요. 도서관에 로그인해 대출조회에서 확인해 주세요."],
    sources: [dormitory ? { label: "남서울대 통합로그인", url: "https://sso.nsu.ac.kr/" } :
      { label: "성암기념중앙도서관 대출조회", url: "https://nsulib.nsu.ac.kr/myloan/list" }],
  };
}

const displayDate = (iso: string) => iso.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, "$1년 $2월 $3일");
const admissionEvidence = ({ title, url, publisherUrl, fileName, page, text }: Passage): Evidence =>
  ({ kind: "official", title, url, publisherUrl, fileName, page, quote: text, externalPdf: true, extraction: "ocr" });

function checkedAdmissionRows(guide: Bundle | undefined) {
  const file = guide?.admissionPdfUrl;
  return file && officialCampusUrl(file) ? guide.passages.filter(row => row.kind === "official" &&
    row.extraction === "ocr" && row.externalPdf && row.page && row.url === file && row.publisherUrl === guide.url) : [];
}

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
    const body = post.bundle?.passages.find(passage => passage.kind === "official" && !passage.extraction && !passage.fileName);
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

function shortSourceExcerpts(question: string, passages: Iterable<Passage>, topic?: string) {
  const searchText = (value: string) => value.replace(/포탈/g, "포털");
  const words = [...new Set((question.match(/(?:\d+)?[가-힣]{2,}/g) ?? [])
    .map(word => searchText(word).replace(/(?:에서는|에서|이라면|에선|하려면|하는|되는|으로|까지|에게|은|는|이|가|을|를|에|도|과|와)$/, ""))
    .filter(word => word.length >= 2 && word !== topic &&
      !/^(?:\d{4}학년도|남서울대(?:학교)?|학년도|학기|학교|신청|가능해|필요한지도|있어도|안내|따르면|공지|공고|알려줘|언제|이번|지금|다음|지난|있어|같은|해야|각각|다른|할게)$/.test(word)))];
  const matches = [...passages].filter(row => row.kind === "official" && !row.extraction && officialCampusUrl(row.publisherUrl ?? row.url ?? "")).flatMap(row => {
    const snippets = row.text.split(/(?<!\()\s*[※○●•◆]\s*|(?:^|\s)[가나다라마바사아자차카타파하]\.\s+|(?<=[가-힣][.!?])\s+|\s+(?=\d{1,2}\.\s+[가-힣])/);
    const narrowed = snippets.flatMap(snippet => {
      const text = snippet.trim();
      if (text.length <= 240) return [text];
      return words.flatMap(word => {
        const match = searchText(text).indexOf(word);
        if (match < 0) return [];
        const start = match < 42 ? 0 : Math.max(0, text.lastIndexOf(" ", match - 42) + 1);
        const limit = Math.min(text.length, start + 224);
        const end = limit === text.length ? limit : text.lastIndexOf(" ", limit);
        return end > match ? [text.slice(start, end)] : [];
      });
    });
    return [...new Set(narrowed)].map(quote => ({ row, quote })).filter(({ quote }) =>
      quote.length >= 12 && !quote.endsWith("(") && quote !== row.title.trim() &&
      !/All Rights Reserved|본문 바로가기.{0,45}검색 바로가기|개인정보처리방침.{0,40}이메일주소무단수집거부/.test(quote) &&
      (!/직원정보.{0,30}연락처/.test(quote) || /연락처|전화번호|직원/.test(question)))
      .map(entry => {
        const text = searchText(entry.quote);
        const exact = words.filter(word => text.includes(word));
        const partial = words.filter(word => !exact.includes(word) && word.length >= 3 && text.includes(word.slice(0, 2)));
        const score = exact.reduce((value, word) => value + Math.min(7, word.length + 2), 0) + partial.length;
        return { ...entry, words: [...exact, ...partial], score, exact: exact.length };
      });
  }).filter(entry => topic ? entry.score > 0 : entry.exact > 0 && entry.score >= 5).sort((a, b) => b.score - a.score);
  const excerpts: typeof matches = [];
  const covered = new Set<string>();
  for (const entry of matches) {
    // When the model is unavailable, separate documents have not been
    // reconciled. Do not splice unrelated instructions into one excerpt.
    const first=excerpts[0]?.row;
    if(first && ((entry.row.publisherUrl??entry.row.url)!==(first.publisherUrl??first.url) ||
      first.url!==entry.row.url || first.fileName!==entry.row.fileName))continue;
    if (excerpts.length === 3 || (!topic && entry.score < matches[0].score * .6)) break;
    if (!entry.words.some(word => !covered.has(word))) continue;
    if (excerpts.some(prior => prior.quote.includes(entry.quote) || entry.quote.includes(prior.quote))) continue;
    excerpts.push(entry);
    entry.words.forEach(word => covered.add(word));
  }
  if (!excerpts.length) return undefined;
  return {
    heading: "공식 공지의 관련 문구",
    text: excerpts.length === 1 ? excerpts[0].quote : excerpts.map(({ quote }) => "- " + quote).join("\n"),
    evidence: excerpts.map(({ row, quote }) => ({
      kind: "official" as const, title: row.title, url: row.url, publisherUrl: row.publisherUrl,
      fileName: row.fileName, page: row.page, locator: row.locator, postedAt: row.postedAt, modifiedAt: row.modifiedAt, quote,
    })),
  };
}

const contactRole = /전공\s*주임|학과\s*사무실|학과\s*행정실|대학원\s*교학과|행정\s*사무실/g;
const contactPhone = /(?:전화(?:번호)?|TEL)\s*[.:：]?\s*(0\d{1,2}[- ]\d{3,4}[- ]\d{4})(?!\d)/i;
const requestedContactRoles = (question: string) => /전화|연락처/.test(question)
  ? [...new Set([...question.matchAll(contactRole)].map(match => match[0].replace(/\s/g, "")))] : [];

function officialContactSections(question: string, passages: Map<string, Passage>): CampusInfoResult["sections"] {
  const roles = requestedContactRoles(question);
  if (!roles.length) return [];
  const matches = [...passages.values()].filter(row => row.kind === "official" && !row.extraction && officialCampusUrl(row.publisherUrl ?? row.url ?? ""))
    .flatMap(row => {
      const labels = [...row.text.matchAll(contactRole)];
      return labels.flatMap((label, index) => {
        const role = label[0].replace(/\s/g, "");
        if (!roles.includes(role)) return [];
        const segment = row.text.slice(label.index, Math.min(label.index + 80, labels[index + 1]?.index ?? Infinity));
        const phone = contactPhone.exec(segment);
        if (!phone) return [];
        const quote = segment.slice(0, phone.index + phone[0].length).trim();
        return [{ role, row, quote, number: phone[1].replace(/ /g, "-") }];
      });
    });
  const sections = roles.flatMap(role => {
    const selected = matches.filter(match => match.role === role);
    if (new Set(selected.map(match => match.number)).size !== 1) return [];
    const [{ row, quote, number }] = selected;
    const evidence = checkRef({ passageId: row.id, quote, translation: "" }, passages);
    return evidence ? [{ heading: role, text: number, evidence: [evidence] }] : [];
  });
  return sections.length === roles.length ? sections : [];
}

export async function readStoredCampusGuide(
  sources:Pick<CampusInfoSources,"snapshot">,input:NoticeInput,signal:AbortSignal,checkedAt=new Date().toISOString(),
  notices?:Partial<Pick<CampusCatalog,"savedNotices"|"savedLinks">>,
):Promise<CampusInfoResult|undefined>{
  const topic=storedGuideTopic(input.text);
  if(topic===undefined)return;
  signal.throwIfAborted();
  // A restriction on sources is binding, including when the date cannot
  // be established offline. Never drop into the normal research route.
  const canRead=input.kind==="text"&&!input.attachment&&!input.verify&&!!topic&&!/https?:|20\d{2}|[12]\s*학기|작년|지난|내년|다음\s*학기/i.test(topic);
  const cached=canRead&&sources.snapshot?await sources.snapshot(topic,signal):undefined;
  if(!cached&&notices?.savedNotices&&input.kind==="text"&&!input.attachment&&!input.verify&&
     topic&&!/https?:|작년|지난|내년|다음\s*학기|바뀌|정정|최신|현재|오늘|이번|연장|지금/.test(topic)){
    const stored=await notices.savedNotices(topic,signal);
    const answer=extractEventFacts(topic,checkedAt,stored.map(row=>row.bundle));
    const source=answer&&stored.find(row=>row.bundle.url===answer.sources[0]?.url);
    if(answer&&source){
      const stamp=new Date(source.fetchedAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"});
      return {...answer,question:input.text,storedOnly:true,scopeLabel:"저장된 공지 · 현재 적용 여부 미확인",
        notes:[...answer.notes,"저장된 공지 본문은 "+stamp+" (한국 시간)에 확인했어요. 현재도 같은지는 확인하지 않았어요."]};
    }
  }
  const links=!cached&&input.kind==="text"&&!input.verify&&!input.attachment&&notices?.savedLinks
    ?await notices.savedLinks(topic,signal):[];
  const excerpt=cached&&shortSourceExcerpts(topic,cached.passages);
  // Snapshot retrieval already checks the requested fields against this
  // single page. Korean spacing may still disagree with excerpt term search.
  const verbatim=cached?.passages.slice(0,2).map(row=>({
    heading:"저장된 공식 원문 발췌",text:row.text,
    evidence:[{title:row.title,url:row.url,publisherUrl:row.publisherUrl,kind:"official" as const,quote:row.text}],
  }))??[];
  return {
    kind:"campus-info",title:cached?.title??"저장된 공식 안내",question:input.text,checkedAt,format:"overview",
    storedOnly:true,scopeLabel:"저장된 안내 · 현재 적용 여부 미확인",
    sections:excerpt?[{...excerpt,heading:"저장된 공식 원문 발췌"}]:verbatim,
    sources:cached?[{url:cached.url,label:cached.title}]:links,
    notes:cached?cached.notices:links.length?["저장된 목록에서 관련 공지 제목만 찾았어요. 본문과 현재 적용 여부는 확인하지 않았어요."]:["저장된 공식 안내에서 질문에 맞는 원문을 찾지 못했어요. 현재 적용되는 내용은 확인하지 않았어요."],
  };
}

export async function runCampusInfo(
  sources: Pick<CampusInfoSources, "search"> & Partial<Pick<CampusInfoSources,"freshGuide">>,
  providers: Pick<Providers, "ask">,
  question: string,
  signal: AbortSignal,
  checkedAt = new Date().toISOString(),
  notices?: Pick<CampusCatalog, "search">,
  run?: Investigation,
): Promise<CampusInfoResult> {
  const examples = requestsThesisExamples(question);
  const rule = examples ? undefined : campusRuleRequest(question);
  const admission = !rule && isAdmissionsQuestion(question);
  const archiveScope=admission?admissionArchiveScope(question):undefined;
  const useAcademicNotices = !rule || rule.source === "academic";
  const academic = !admission && !examples && notices && useAcademicNotices
    ? academicNoticeRequest(question, checkedAt, rule?.academicTopic) : undefined;
  const relatedAcademic = academic || admission || examples || !useAcademicNotices ? [] : relatedAcademicNoticeRequests(question, checkedAt);
  const seasonal = !rule && !examples && !admission ? seasonalNoticeRequest(question,checkedAt) : undefined;
  const explicitTerm = academicTerm(question, true);
  const focus=applicationFocus(question,checkedAt);
  const guard = noticeScopeGuard(question);
  const sponsorBound=(title:string)=>!guard.year||sameNamedInstitution(question,title);
  const matchesNamed=(b:Bundle)=>guard.validBundle(b)&&sponsorBound(b.title);
  const datedNotices = async () => {
    if(notices&&archiveScope)return archivedAdmissionNotices(archiveScope,notices,signal,checkedAt,run);
    if (!notices || examples || admission || weekdayServiceQuestion(question) || rule?.source === "library" || (rule?.source === "academic" && !academic)) return [];
    const checked = Date.parse(checkedAt);
    if (seasonal) {
      const accepts = ({ title, posted }: { title: string; posted: string }) =>
        sameSeasonalNoticeTitle(title, seasonal) && campusPostingTime(posted) <= checked;
      const found = await notices.search(seasonal.query, signal, seasonal.query, { keyword: seasonal.keyword, accepts });
      return found.bundles.filter(bundle => officialCampusUrl(bundle.url) && sameSeasonalNoticeTitle(bundle.title, seasonal));
    }
    const scopes = academic ? [academic] : relatedAcademic;
    if (scopes.length) {
      const bundles: Bundle[] = [];
      const asksResult = /(?:합격|선발|결과|명단|발표)/.test(question);
      for (const scope of scopes) {
        const accepts = ({ title }: { title: string }) => sameAcademicNoticeTitle(title, scope) && (asksResult || !/합격|명단|결과\s*(?:발표|안내)/.test(title));
        const found = await notices.search(scope.query, signal, scope.query, { keyword: scope.topic, accepts });
        bundles.push(...academicNoticeBundles(found.bundles, scope));
      }
      return bundles;
    }
    if (rule?.source === "dormitory" || (explicitTerm && /기숙사|생활관|엘림/.test(question) && /지원|모집|신청|입사|선발/.test(question))) {
      const query = explicitTerm ? `엘림생활관 ${explicitTerm.year}학년도 ${explicitTerm.semester}학기 모집` : "엘림생활관 재학생 모집";
      const residents = rule?.source === "dormitory" || /재학생/.test(question);
      const matchingTitle = (title: string) => {
        const term = academicTerm(title, true);
        return term && (!explicitTerm || (term.year === explicitTerm.year && term.semester === explicitTerm.semester)) &&
          /기숙사|생활관/.test(title) && /모집/.test(title) && (!residents || /재학생/.test(title)) &&
          !/합격|명단|결과/.test(title);
      };
      const accepts = ({ title, posted }: { title: string; posted: string }) => Boolean(matchingTitle(title) && campusPostingTime(posted) <= checked);
      const found = await notices.search(query, signal, query, { keyword: "엘림생활관", accepts });
      const matched = found.bundles.filter(bundle => matchingTitle(bundle.title));
      if (explicitTerm) return matched;
      const termRanks = matched.map(bundle => academicTerm(bundle.title, true)!).map(term => Number(term.year) * 2 + Number(term.semester));
      const latest = Math.max(...termRanks);
      return matched.filter((_, index) => termRanks[index] === latest);
    }
    const oldest = /20\d{2}/.test(question) ? -Infinity : checked - 366 * 24 * 60 * 60_000;
    const accepts = ({ title, posted }: { title: string; posted: string }, indexedBodyHit=false,semanticHit=false) => {
      const published = campusPostingTime(posted);
      return guard.validTitle(title)&&sponsorBound(title)&&
        (Boolean(guard.named) || guard.libraryRegular || noticeTopicMatches(question, title) || indexedBodyHit || semanticHit) &&
        published <= checked && published >= oldest;
    };
    return (await notices.search(question, signal, question, { accepts, discoverTitles: guard.named?accepts:undefined,
      preferNamed:true, narrowTitles:focus?.narrowTitles, methodOnly:focus?.methodOnly })).bundles;
  };
  const saved=!academic&&!seasonal&&!admission&&!examples&&!archiveScope&&!relatedAcademic.length&&rule?.source!=="academic"
    ? await sources.freshGuide?.(question,signal) : undefined;
  const [candidates, related] = saved ? [[] as Bundle[],{bundles:[saved] as Bundle[],departments:[] as string[],missed:0}] as const : await Promise.all([
    datedNotices(),
    academic || seasonal || rule?.source === "academic" ? Promise.resolve({ bundles: [], departments: [], missed: 0 }) : sources.search(question, signal),
  ]);
  if(archiveScope?.asksStatus){
    return admissionPublicationAnswer(archiveScope,question,checkedAt,candidates,related.bundles);
  }
  const authority="authority" in related?related.authority:undefined;
  const namesAuthority=(b:Bundle)=>{
    if(!authority)return true;
    const compact=(x:string)=>x.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu,"");
    const name=compact(authority.name).replace(/홈페이지|바로가기/g,"");
    return (officialCampusUrl(b.url)&&new URL(b.url).origin===authority.origin)||
      (!authority.onlyOrigin&&name.length>=4&&compact(b.title).includes(name));
  };
  const noticeBundles = archiveScope?candidates:candidates.filter(b=>matchesNamed(b)&&namesAuthority(b));
  const guide = certificateGuide(question, noticeBundles, checkedAt);
  if (guide) {
    if (run) run.stats.completion = { state: "verified", missing: 0, filled: guide.sections.length, searched: false };
    return guide;
  }
  const unique = new Map(related.bundles.filter(b=>admission || examples || matchesNamed(b)).map(bundle => [bundle.url, bundle]));
  for (const bundle of noticeBundles) unique.delete(bundle.url);
  const bundles = [...new Map(noticeBundles.map(bundle => [bundle.url, bundle])).values(), ...unique.values()];
  signal.throwIfAborted();
  const requestedTypes = admission ? admissionTypesIn(question) : [];
  const requestedYears = admission ? [...question.matchAll(/(20\d{2})\s*(?:학년도|년도)/g)].map(match => match[1]) : [];
  const currentSources = bundles.filter(bundle => {
    if(archiveScope&&!archiveScope.acceptsTitle(bundle.title))return false;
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
  if (seasonal) result.scopeLabel = seasonal.label;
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
  if (rule) {
    const { sections, missing, conflicts } = answerCampusRule(rule, noticeBundles, answerSources);
    result.fieldChecks=rule.fields.map(({heading:name})=>({name,state:conflicts.includes(name)?"conflict":missing.includes(name)?"missing":"verified"}));
    result.checkSource="rule";
    result.title = rule.title;
    result.format = "list";
    result.sections = sections;
    if (rule.source === "dormitory" && noticeBundles.length) {
      const term = academicTerm(noticeBundles[0].title, true);
      if (term) result.scopeLabel = term.year + "학년도 " + term.semester + "학기";
    }
    if (missing.length) notes.push("공식 원문으로 확인하지 못한 항목이 있어요. " + missing.join(" · "));
    return result;
  }
  if (!answerSources.some(bundle => bundle.passages.length)) {
    notes.push(examples ? "읽을 수 있는 공식 자료에서 개별 제목을 확인하지 못했어요." : "공개 원문에서 질문에 답할 자료를 찾지 못했어요. 학과나 자료 이름을 덧붙이면 다시 찾아볼 수 있어요.");
    return result;
  }

  const hours = weekdayServiceHours(question,answerSources);
  if (hours.length) {
    result.title = hours[0].evidence[0].title + " 운영시간";
    result.format = "list";
    result.sections = hours;
    return result;
  }
  const items = answerSources.flatMap(bundle => bundle.passages);
  const guides = admission ? currentSources.filter(bundle => bundle.passages.some(row => row.board === "입학처 모집요강 목차")) : [];
  const overview = guides.length > 0 && asksAdmissionGuideOverview(question);
  const onlineSchedule = guides.length > 0 && asksAdmissionOnlineSchedule(question);
  const documentMethods = guides.length ? admissionDocumentMethods(question) : [];
  const selectionEvents = guides.length ? firstSelectionEvents(question) : [];
  if (guides.length) {
    result.guidePages = guides.flatMap(bundle => {
      const pdf = Boolean(bundle.admissionPdfUrl && officialCampusUrl(bundle.admissionPdfUrl));
      return rankAdmissionOutline(bundle, question).slice(0, 4).map(({ heading, page }) => ({
        title: guides.length === 1 ? heading : bundle.title + " · " + heading, page, pdf,
        url: pdf ? bundle.admissionPdfUrl! : bundle.url,
      }));
    }).slice(0, 8);
  }

  if (selectionEvents.length) {
    result.title = "최초 합격자 일정";
    result.format = "schedule";
    const guide = guides.length === 1 ? guides[0] : undefined;
    if (guide) result.scopeLabel = guide.title;
    const page = result.guidePages?.find(row => /합격자\s*발표.*등록/.test(row.title))?.page;
    const rows = checkedAdmissionRows(guide).filter(row => row.page === page);
    const startRequested = /언제\s*부터|시작일|등록\s*(?:시작|개시)/.test(question);
    const fullPeriod = /등록\s*기간/.test(question) && !/마감|기한|마지막/.test(question);
    const endRequested = !startRequested || fullPeriod || /마감|기한|종료|언제\s*까지/.test(question);
    const missing: string[] = [];
    result.sections = selectionEvents.flatMap(event => {
      const heading = event === "announcement" ? "최초 합격자 발표" : "최초 합격자 등록 마감";
      const matches = rows.filter(row => row.admissionSelectionDate?.event === event);
      const row = matches.length === 1 ? matches[0] : undefined;
      const date = row?.admissionSelectionDate;
      if (!row || !date) { missing.push(event === "registration" ? "최초 합격자 등록 일정" : heading); return []; }
      const evidence = [admissionEvidence(row)];
      if (date.event === "announcement") return [{ heading, text: displayDate(date.day) + " " + date.clock, evidence }];
      return [
        ...((startRequested || fullPeriod) ? [{ heading: "최초 합격자 등록 시작일", text: displayDate(date.start), evidence }] : []),
        ...(endRequested ? [{ heading, text: displayDate(date.day) + " " + date.clock, evidence }] : []),
      ];
    });
    if (missing.length) notes.push(missing.join(" 및 ") + "을 확정하지 못했어요. 모집요강의 합격자 발표 및 등록 항목을 확인해 주세요.");
    return result;
  }

  if (documentMethods.length) {
    result.title = "추가서류 제출 일정";
    result.format = "comparison";
    const guide = guides.length === 1 ? guides[0] : undefined;
    if (guide) result.scopeLabel = guide.title;
    const rows = checkedAdmissionRows(guide);
    const missing: string[] = [];
    result.sections = documentMethods.flatMap(method => {
      const heading = method === "visit" ? "방문 제출 마감" : "등기우편 소인 기준";
      const matches = rows.filter(row => row.admissionDocumentDate?.method === method);
      const row = matches.length === 1 ? matches[0] : undefined;
      const date = row?.admissionDocumentDate;
      if (!row || !date) { missing.push(heading); return []; }
      return [{ heading, text: displayDate(date.end) +
        (date.method === "visit" ? " " + date.clock : " 우체국 소인분까지 인정"), evidence: [admissionEvidence(row)] }];
    });
    if (missing.length) notes.push(missing.join(" 및 ") + "을 확정하지 못했어요. 모집요강의 전형일정에서 확인해 주세요.");
    return result;
  }

  if (overview || onlineSchedule) {
    result.title = onlineSchedule ? "인터넷 원서접수 일정" : guides.length === 1 ? guides[0].title : "공식 모집요강";
    result.format = "schedule";
    const rows = guides.flatMap(bundle => bundle.passages).filter(row => row.kind === "official" && row.admissionOnlineDates &&
      row.externalPdf && row.page && officialCampusUrl(row.url ?? ""));
    if (guides.length === 1 && rows.length === 1 && rows[0].admissionOnlineDates) {
      const { admissionOnlineDates: dates, title } = rows[0];
      const evidence = [admissionEvidence(rows[0])];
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
  const pdfEligibility = scannedEligibility(answerSources, question);
  if (pdfEligibility && !/기간|언제|마감|어떻게|방법|절차/.test(question)) {
    result.title = pdfEligibility.title;
    result.sections = [{ heading: pdfEligibility.pdfOcrField.label, text: pdfEligibility.pdfOcrField.value, evidence: [pdfEligibility] }];
    return result;
  }
  const readable = answerSources.map(bundle => ({ ...bundle,
    passages: bundle.passages.filter(row => !row.extraction && row.board !== "입학처 모집요강 목차" &&
      (!focus || covers(focus.topic,row.title) || covers(focus.topic,row.text) || covers(focus.topic,row.fileName??"")) &&
      sameTerm(question, {title:row.title,quote:row.text})),
  }));
  if (!readable.some(bundle => bundle.passages.length)) {
    const image = answerSources.flatMap(b => b.passages).find(p=>p.extraction==="ocr" && /^(?:안내 이미지|게시글 이미지 \d+)$/.test(p.fileName??"") && !p.page && (!focus || covers(focus.topic,p.title)) &&
      p.kind==="official" && p.publisherUrl && officialCampusUrl(p.publisherUrl));
    if (image) {
      result.title = image.title;
      notes.push("공식 안내가 이미지로 올라와 있어 글자를 정확히 확인하기 어려워요. 아래 공식 자료에서 원본을 확인해 주세요.");
      return result;
    }
    if (guides.length === 1) result.title = guides[0].title;
    if (!guides.length || !/모집\s*(?:학년도|연도)|몇\s*학년도/.test(question)) {
      notes.push(guides.length ? "질문하신 세부 내용은 확정하지 못했어요. 아래에서 모집요강 원문을 확인할 수 있어요." :
        "읽을 수 있는 공식 본문에서 답변 근거를 찾지 못했어요.");
    }
    return result;
  }

  const pair = !academic && !admission && !seasonal && !examples && !related.departments.length &&
    pairedValues(question,readable.filter(b=>!noticeBundles.some(n=>n.url===b.url)));
  if(pair){
    result.title=pair.heading;
    result.sections=[{...pair,heading:"공식 원문"}];
    return result;
  }
  const context = await researchContext(readable, [], question, 15, "",run);
  const contacts = officialContactSections(question, context.passages);
  if (contacts.length && planQuestion(question).fields.every(field=>field==="연락처")) {
    result.title = "공식 연락처";
    result.format = "list";
    result.sections = contacts;
    return result;
  }
  const named = !academic && !admission && !seasonal && !examples ? namedNoticeFields(question, noticeBundles) : undefined;
  function showNamedFields() {
    if (!named) return;
    result.title = named.title;
    result.sections = named.sections;
    result.format = "overview";
    if (named.missing.length) notes.push("공식 원문으로 확인하지 못한 항목이 있어요. "+named.missing.join(" · "));
  }
  if (named && !named.missing.length) {
    showNamedFields();
    return result;
  }
  const fields=requestedFields(question);
  async function exactLocalAnswer(){
    if(academic||seasonal||examples||admission||rule||(!guard.named&&!guard.year))return;
    // Do not attach an answer to a neighbouring announcement or splice
    // fields across separate URLs. A competing changed notice requires review.
    const event=eventSearch(question,checkedAt,true);
    const namedSponsor=guard.year&&!sameNamedInstitution(question,"");
    const pool=readable.filter(b=>b.passages.length&&(guard.named||namedSponsor||(
      noticeBundles.some(n=>n.url===b.url)&&
      (event?.score(b.title,b.passages.find(p=>p.postedAt)?.postedAt??"")??0)>=6)));
    if(pool.some(b=>/정정|변경|연장|취소|재공고/.test(b.title)))return;
    const parsed=await Promise.all(pool.slice(0,8).map(b=>selectArticleRows(question,checkedAt,b,undefined,signal,
      {allowPartialLocal:true,onlyIdentifiableLocal:true})));
    const supported=parsed.filter(x=>x!==undefined);
    if(!supported.length)return;
    const signature=(r:CampusInfoResult)=>r.sections.map(s=>s.text.replace(/\s+/g,"")).sort().join("\n");
    // If sources disagree, do not prefer a convenient value or merge them.
    if(supported.some(r=>signature(r)!==signature(supported[0])))return;
    return supported[0];
  }
  const output = await providers.ask(campusAnswer({
    requestedAspects: planQuestion(question).fields, requestedFields:fields.map(f=>f.label), question, checkedAt, academicTerm: academic ? result.scopeLabel : undefined,
    departments: related.departments, admissionYear: year, passages: context.data.passages,
  }), campusAnswerSchema, signal, 2600).catch(async error => {
    signal.throwIfAborted();
    if (!(error instanceof ModelUnavailableError)) throw error;
    const local=await exactLocalAnswer();
    if(local){
      result.title=local.title;
      result.fieldChecks=local.fieldChecks;
      result.sections=local.sections;
      result.sources=local.sources;
      notes.push(...local.notes,error.message);
      return undefined;
    }
    if (named) {
      showNamedFields();
      notes.push(error.message);
      return undefined;
    }
    const matchingNotices = new Set(noticeBundles.map(bundle => bundle.url));
    const passages = [...context.passages.values()];
    const exactScope = explicitTerm && matchingNotices.size
      ? passages.filter(row => matchingNotices.has(row.publisherUrl ?? row.url ?? "")) : passages;
    const roles = requestedContactRoles(question);
    const relevantPassages = roles.length ? exactScope.filter(row => contactPhone.test(row.text) &&
      [...row.text.matchAll(contactRole)].some(match => roles.includes(match[0].replace(/\s/g, "")))) : exactScope;
    const safe = relevantPassages.filter(p=>guard.validTitle(p.title) && guard.validQuote(p.text));
    const excerpts = shortSourceExcerpts(question, safe, academic?.topic);
    if (excerpts) {
      result.sections = [{ ...excerpts, heading: "공식 원문 발췌" }];
      if (academic) result.title = [result.scopeLabel, academic.topic + " 안내"].filter(Boolean).join(" ");
      notes.push("AI 요약을 확정하지 못했어요. 질문과 관련된 공식 원문을 발췌했어요.");
    } else notes.push("질문과 관련된 공식 원문 구절을 확정하지 못했어요.");
    notes.push(error.message);
    return undefined;
  });
  if (!output) return result;
  if (named && !output.sections.length) {
    showNamedFields();
    return result;
  }
  result.title = output.title;
  result.format = output.format;
  let removed=0;
  const conflicts: Evidence[]=[];
  const approved=output.sections.flatMap(section=>{
    const evidence=checkedRefs(section.refs,context.passages,question).filter(e=>e.kind==="official" && !e.extraction &&
      (officialCampusUrl(e.publisherUrl ?? "") || officialCampusUrl(e.url ?? "")));
    const conflict=conflictingProofs(evidence,context.passages);
    if(conflict.length) { conflicts.push(...conflict); removed++; return []; }
    const checked=reviewText(section.heading,section.text,evidence,output.format==="overview" || output.format==="list");
    if(!checked){removed++;return [];}
    if(checked.trimmed)removed++;
    return [checked.section];
  });
  const canSort=output.format==="overview"||output.format==="list";
  const filled=canSort && !conflicts.length ? completeLabelled(question,approved,context.passages) : [];
  const ordered=orderAndCheck(question,[...approved,...filled],canSort);
  result.sections=ordered.sections;
  if (run)run.stats.review={total:output.sections.length,kept:approved.length,filtered:removed,filled:filled.length};
  const missing=fields.filter(field=>!result.sections.some(section=>fieldAnswered(field,section.heading,section.text,section.evidence)));
  const missingNames=[...new Set([...ordered.missing,...missing.map(field=>field.label)])];
  const requested=[...new Set([...planQuestion(question).fields,...fields.map(f=>f.label)])];
  if(requested.length>1||fields.length){
    result.checkSource="aspects";
    result.fieldChecks=requested.map(name=>({name,state:missingNames.includes(name)?(conflicts.length?"conflict":"missing"):"verified"}));
  }
  if(missingNames.length)notes.unshift("공식 원문으로 확인하지 못한 항목이 있어요. "+missingNames.join(" · "));
  if(conflicts.length){
    result.format="overview";
    result.sections.push({heading:"원문마다 안내가 달라요",text:"같은 항목의 값이 달라 하나로 정할 수 없어요. 두 근거에서 적용 대상과 변경일을 확인해 주세요.",evidence:conflicts.slice(0,2)});
  }
  if(removed || !result.sections.length || !groundedText("",output.title,result.sections.flatMap(section=>section.evidence))) {
    result.title = result.scopeLabel || "학교 정보 확인";
  }
  result.followUp = clarification(output.followUp);
  if (/졸업|이수/.test(question) && /내가|나도|제가|우리\s*과|내\s*기준|제\s*기준|졸업\s*가능/.test(question)) {
    result.followUp = !related.departments.length ? "어느 학과 기준으로 확인할까요?" :
      !year ? "몇 년도에 입학하셨나요? 입학연도에 적용되는 기준을 확인할게요." : result.followUp;
  }
  if (!conflicts.length) {
    const local=await exactLocalAnswer();
    const origin=local?.sources[0]?.url;
    if(local&&origin&&(result.sections.length===0 || result.sections.every(s=>
      s.evidence.length && s.evidence.every(e=>(e.publisherUrl??e.url)===origin)))){
      const existing=result.sections.flatMap(s=>s.evidence);
      const additions=local.sections.filter(s=>!s.evidence.some(c=>existing.some(e=>e.quote.includes(c.quote)||c.quote.includes(e.quote))));
      if(additions.length){
        result.sections.push(...additions);
        if(!existing.length){result.title=local.title;result.sources=local.sources;result.fieldChecks=local.fieldChecks;result.checkSource=undefined;}
        notes.push("같은 공식 원문에서 빠진 항목을 다시 확인했어요.");
      }
    }
  }
  if (!result.sections.length) {
    const excerpts = academic ? shortSourceExcerpts(question, context.passages.values(), academic.topic) : undefined;
    if (academic && excerpts) {
      result.title = [result.scopeLabel, academic.topic + " 안내"].filter(Boolean).join(" ");
      result.format = "overview";
      result.sections = [excerpts];
    } else notes.push("공식 자료에서 인용으로 확인된 답변을 만들지 못했어요.");
  } else if (removed && !conflicts.length) notes.push("원문에서 확인할 수 있는 내용만 정리했어요.");
  return result;
}
