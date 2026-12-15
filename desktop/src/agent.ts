import { noticeScopeGuard, sameNamedInstitution } from "./notice-scope.ts";
import {programScope} from "./program-scope.ts";
import { checkedRefs,conflictingProofs,reviewText } from "./answer-review.ts";
import type { Investigation } from "./investigation.ts";
import { planQuestion } from "./question-plan.ts";
import { requestedFields, accountForFields, verifiedCondition } from "./evidence-checks.ts";
import { normalized, safeWebUrl } from "../../lib/verification.ts";
import { sourcePriority } from "../../lib/source-policy.ts";
import { campusSourceTier as sourceTier } from "./campus-source-policy.ts";
import { noticeAssessmentSchema, noticePlanSchema } from "./contracts.ts";
import type { Claim, Eligibility, Evidence, NoticeInput, NoticeResult } from "./contracts.ts";
import { selectContext, researchContext, userPassages } from "./documents.ts";
import type { Bundle, Reader } from "./documents.ts";
import { noticeAssessment, noticePlan } from "./prompts.ts";
import { AppError } from "./providers.ts";
import type { Hit, Providers } from "./providers.ts";
import type { CampusCatalog, RecentPost } from "./campus-catalog.ts";
import { noticeLocation, nsuBoards, readNsuNotice } from "./nsu-source.ts";
import { htmlNoticeLocation, readHtmlNotice } from "./campus-html-boards.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import { asksBothNoticePeriods, asksOriginalPeriod, extensionTitleDate, groundNoticeDeadline, groundNoticePeriod, noticeRevision, noticeTopicMatches, requestsNoticePeriod } from "./notice-deadline.ts";
import { academicNoticeBundles, academicNoticeLabel, academicNoticeRequest, sameAcademicNoticeTitle, seasonalNoticeRequest, sameSeasonalNoticeTitle } from "./academic-notices.ts";
import { readScannedNotice, scannedEligibility } from "./scanned-notice.ts";
import { resolveRevisedNotice } from "./notice-revisions.ts";
import { campusPostingTime } from "./campus-dates.ts";

async function collect(reader: Reader, hits: Hit[], signal: AbortSignal, used: Set<string>, limit: number) {
  const urls = hits.flatMap(hit => {
    const url = safeWebUrl(hit.url);
    if (!url || used.has(url)) return [];
    const tier = sourceTier(url);
    if (tier === "excluded") return [];
    return [{ ...hit, url, priority: sourcePriority[tier] }];
  }).sort((a, b) => a.priority - b.priority).filter((hit, i, all) => all.findIndex(other => other.url === hit.url) === i).slice(0, limit);
  urls.forEach(hit => used.add(hit.url));
  const found = await Promise.all(urls.map(hit => reader.read(hit.url, hit.title, signal)));
  return found.flatMap(bundle => bundle ? [bundle] : []);
}

function scheduleEvidence(bundles: Bundle[], question: string, direct?: string) {
  return bundles.filter(bundle => officialCampusUrl(bundle.url) && (bundle.url === direct || noticeTopicMatches(question, bundle.title)))
    .flatMap(bundle => bundle.passages.flatMap(passage => {
      if (passage.kind !== "official" || (passage.extraction === "ocr" && !passage.ocrDeadlineLines?.length && !passage.pdfOcrField)) return [];
      const { text, ...proof } = passage;
      return [{ ...proof, publisherUrl: proof.publisherUrl ?? bundle.url, quote: text } satisfies Evidence];
    }));
}

const questionsOutsideDates = /방법|어떻게|대상|조건|절차|링크|제출물|서류|준비물|자격|문의|전화|어디|위치|예외|차이|같아|같나요|동일|등록금/;
const scholarshipBoardId = nsuBoards.find(board => board.menu === 189)!.id;
const otherWorkStudySteps = /집중\s*근로|근로지|근로기관|배정|명단|결과|교육|서류|가구원|출근부/;

export async function readExplicitExtendedDeadline(
  campus: Pick<CampusCatalog, "search">, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(),
): Promise<NoticeResult | undefined> {
  if (input.kind !== "text" || input.verify || input.attachment || questionsOutsideDates.test(input.text) ||
    otherWorkStudySteps.test(input.text)) return undefined;
  const period = /(20\d{2})\s*(?:학년도|년)?\s*((?:여름|겨울)방학)/.exec(input.text);
  if (!period || !/국가\s*근로/.test(input.text) || !/연장/.test(input.text) || !/마감|언제\s*까지/.test(input.text) ||
    asksOriginalPeriod(input.text) || asksBothNoticePeriods(input.text) ||
    /시작|언제\s*부터|맞(?:아|나요|는지)|사실|진짜/.test(input.text)) return undefined;
  const [, year, season] = period;
  const now = Date.parse(checkedAt);
  const accepts = ({ title, posted }: { title: string; posted: string }) => {
    const published = campusPostingTime(posted);
    return Number.isFinite(published) && published <= now && title.match(/20\d{2}/)?.[0] === year && title.replace(/\s/g, "").includes(season) &&
      /국가\s*근로.{0,32}(?:신청|접수)/.test(title) && !!noticeRevision(title) &&
      !otherWorkStudySteps.test(title);
  };
  const found = await campus.search("국가근로 " + year + " " + season + " 연장", signal, input.text,
    { accepts, boardIds: [scholarshipBoardId], listCandidates: true });
  const latest = (found.recentPosts ?? []).filter(post => accepts(post) && noticeLocation(post.url)?.board.id === scholarshipBoardId)
    .sort((a, b) => campusPostingTime(b.posted) - campusPostingTime(a.posted));
  const [post, next] = latest;
  if (!post) return undefined;
  const titleProof: Evidence = { kind: "official", title: post.title, quote: post.title, url: post.url, postedAt: post.posted };
  const evidence = post.bundle ? scheduleEvidence([post.bundle], input.text) : [];
  const item = { id: "1", label: "신청 마감", claim: "연장 공지의 최종 신청 마감" };
  const deadline = groundNoticeDeadline(item, input.text, evidence, true);
  const date = extensionTitleDate(post.title, Number(year), season === "겨울방학");
  const result = {
    kind: "notice" as const, title: post.title, checkedAt, conditions: [],
    notes: [...new Set([...(found.note ? [found.note] : []), ...(post.bundle?.notices ?? [])])].slice(0, 10),
  };
  if ((next && campusPostingTime(next.posted) === campusPostingTime(post.posted)) || deadline?.status === "conflict" ||
    (date && deadline?.end && !deadline.end.startsWith(date))) {
    const sources = [titleProof, ...(deadline?.evidence ?? []), ...(next ? [{ ...titleProof, title: next.title, quote: next.title,
      url: next.url, postedAt: next.posted }] : [])];
    return { ...result, items: [{ ...item, status: "conflict", reason: "공식 근거에서 하나의 마감을 확정하지 못했어요.", evidence: sources }] };
  }
  if ((deadline?.status === "supported" || deadline?.status === "contradicted") && deadline.evidence?.length &&
    /\d{2}:\d{2}$/.test(deadline.end ?? "")) {
    return { ...result, items: [{ ...item, status: deadline.status, reason: deadline.reason, evidence: deadline.evidence }] };
  }
  if (!deadline?.end && evidence.some(proof => proof.ocrDeadlineLines?.length)) {
    return { ...result, items: [{ ...item, status: "unknown",
      reason: "공지 제목과 이미지에서 일치하는 마감을 확인하지 못했어요.", evidence: [titleProof] }] };
  }
  const confirmedDay = deadline?.end ?? date;
  const items: Claim[] = confirmedDay ? [{
    id: "deadline-date", label: "마감일", claim: "최종 신청 마감 날짜", status: "supported",
    reason: (deadline?.end ? "공식 본문" : "공식 공지 제목") + "에서 확인한 마감일은 " + confirmedDay.replace(/ · 시각 미표기$/, "") + "이에요.",
    evidence: deadline?.evidence ?? [titleProof],
  }] : [];
  if (!items.length || !/날짜\s*만|마감일\s*만/.test(input.text)) items.push({
    id: "deadline-time", label: "마감 시각", claim: "최종 신청 마감 시각", status: "unknown",
    reason: confirmedDay ? "공식 원문에서 마감 시각을 확인하지 못했어요." : "공식 원문에서 마감 날짜와 시각을 확인하지 못했어요.",
    evidence: items.length ? [] : [titleProof],
  });
  return { ...result, items };
}

export async function readExplicitSchoolSchedule(
  campus: Pick<CampusCatalog, "search">, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(),
): Promise<NoticeResult | undefined> {
  const asksVerification = /맞(?:아|나요|는지)|사실|진짜/.test(input.text);
  const checksPublishedTime = /마감/.test(input.text) && /시각|시간|(?:몇|\d{1,2})\s*시/.test(input.text) && /학교\s*공지|공식|원문/.test(input.text);
  if (input.kind !== "text" || input.verify || input.attachment || questionsOutsideDates.test(input.text) ||
    (asksVerification && !checksPublishedTime) || /상담|필요|수강\s*신청도|언제까지.{0,10}어디/.test(input.text)) return undefined;
  // A topic alone can imply its schedule. An explicit non-date request cannot.
  if (/서류|신청서|증명서|상태|준비물|규정|처리|사유|장소|출력|제출|절차|학적|명단|본문|제목/.test(input.text)) return undefined;
  const scope = academicNoticeRequest(input.text, checkedAt);
  if (!scope || (!requestsNoticePeriod(input.text) && !checksPublishedTime && scope.topic !== "복학")) return undefined;
  const accepts = (entry: { title: string }) => sameAcademicNoticeTitle(entry.title, scope);
  const options = { listCandidates: true, keyword: scope.topic, accepts };
  let found = await campus.search(scope.query, signal, scope.query, options);
  let candidates = academicNoticeBundles(found.bundles, scope);
  if (!candidates.length && found.note?.includes("실시간 검색 응답을 받지 못했어요")) {
    const academicBoard = nsuBoards.find(board => board.menu === 187)!.id;
    found = await campus.search(scope.query, signal, scope.query, { ...options, boardIds: [academicBoard] });
    candidates = academicNoticeBundles(found.bundles, scope);
  }
  const label = academicNoticeLabel(scope, candidates[0]);
  const scopedQuestion = [input.text, label].filter(Boolean).join(" ");
  const revised = resolveRevisedNotice(found.recentPosts ?? [], scopedQuestion, checkedAt, found.note);
  if (revised) return revised;
  const schedule = groundNoticePeriod(scopedQuestion, scheduleEvidence(candidates, input.text), checkedAt);
  if (!schedule && scope.topic !== "복학") return undefined;
  const timeNote = checksPublishedTime && schedule?.end?.endsWith("시각 미표기")
    ? ["공식 공지에서 마감 날짜를 확인했어요. 마감 시각은 확인할 수 없어요."] : [];
  const officialLinks = candidates.flatMap(bundle => bundle.passages[0] ? [{
    kind: "official" as const, url: bundle.url, title: bundle.title, quote: bundle.title,
  }] : []);
  return {
    kind: "notice", title: schedule?.evidence[0]?.title ?? [label, scope.topic + " 일정"].filter(Boolean).join(" "), checkedAt,
    items: [], conditions: [],
    schedule: schedule ?? { status: candidates.length ? "신청 기간 확인 필요" : "공식 공지 확인 필요", evidence: officialLinks },
    notes: [...new Set([...timeNote, ...(schedule ? [] : ["해당 학기의 공식 신청 기간을 확정하지 못했어요."]),
      ...(found.note ? [found.note] : []), ...candidates.flatMap(bundle => bundle.notices)])].slice(0, 10),
  };
}

export async function runNotice(reader: Reader, providers: Providers, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(), campus?: Pick<CampusCatalog, "direct" | "search">, useWebSearch = true, run?: Investigation): Promise<NoticeResult> {
  const guard = noticeScopeGuard(input.kind === "text" && !input.attachment && !input.verify ? input.text : "");
  const bundles: Bundle[] = [];
  const notes: string[] = [];
  const used = new Set<string>();
  const url = input.kind === "public" ? safeWebUrl(input.text) : null;
  if (input.kind === "public" && !url) throw new AppError("확인할 공개 공고 주소를 입력해 주세요.");
  if (url) {
    const direct = await campus?.direct(url, signal);
    if (direct) { bundles.push(direct); used.add(direct.url); }
    else if (direct === undefined) bundles.push(...await collect(reader, [{ url, title: "입력한 공고" }], signal, used, 1));
  }
  const local = input.attachment ? await reader.localPdf(input.attachment.name, input.attachment.bytes, signal).catch(() => []) : [];
  signal.throwIfAborted();
  if (input.attachment && !local.length) notes.push(`${input.attachment.name} · 본문 미확인`);
  if (url && !bundles.length) notes.push("입력한 공고 주소에서 본문을 읽지 못했어요.");
  if (url && !input.verify && !input.attachment && bundles[0]) {
    const scanned = readScannedNotice(bundles[0], checkedAt);
    if (scanned) return scanned;
  }

  const needsDate = input.kind === "kakao" && !input.postedOn && /이번\s*주|이번\s*금요일|다음\s*주|오늘|내일|모레/.test(input.text);
  if (input.kind === "kakao") {
    const descriptions = { direct: "직접 본 공지", forwarded: "전달본", unknown: "게시 경로 모름" };
    notes.push(`사용자 제공 카카오톡 공지 · ${descriptions[input.seen]}`);
  }
  if (needsDate) notes.push("원래 게시일이 없어서 공지의 상대 날짜를 확인할 수 없어요.");

  const documentTitle = bundles[0]?.title;
  const source = url ? [documentTitle, ...selectContext(bundles, [], documentTitle ?? "", 6).passages.values()].map(item => typeof item === "string" ? item : item?.text).filter(Boolean).join("\n") || url : input.text;
  const plan = await providers.ask(noticePlan(`${source.slice(0, 7500)}\n${local.slice(0, 2).map(passage => passage.text).join("\n")}`), noticePlanSchema, signal);
  const fields = input.kind==="text" && !input.attachment ? requestedFields(input.text) : [];
  const privateExtra = input.kind === "kakao" ? userPassages(input.text, "사용자 제공 카카오톡 공지") : [];
  const plainCampusQuestion = campus && input.kind === "text" && !input.attachment && !input.verify;
  const scope = campus && input.kind === "text" && !input.attachment ? academicNoticeRequest(input.text, checkedAt) : undefined;
  const seasonal = plainCampusQuestion ? seasonalNoticeRequest(input.text,checkedAt) : undefined;
  const fixedScope = scope ?? seasonal;
  const program = plainCampusQuestion && !fixedScope ? programScope(input.text) : undefined;
  const query = fixedScope?.query ?? (program ? [program.topic,input.text.match(/20\d{2}\s*(?:학년도|년)?\s*[-.]?\s*[12]\s*학기/)?.[0]].filter(Boolean).join(" ") : plan.query);
  const scopedBundles = (sources: Bundle[]) => (scope ? academicNoticeBundles(sources, scope) :
    seasonal ? sources.filter(bundle => officialCampusUrl(bundle.url) && sameSeasonalNoticeTitle(bundle.title, seasonal)) : program ? sources.filter(b=>program.accepts(b.title)) : sources
  ).filter(b=>guard.validBundle(b)&&(!plainCampusQuestion||sameNamedInstitution(input.text,b.title)));
  const campusQueries = new Set<string>();
  const revisionPosts = new Map<string, RecentPost>();
  const revisionQuestion = input.kind === "text" && !input.verify && !input.attachment &&
    !questionsOutsideDates.test(input.text) && /일정|기간|마감|언제|기한/.test(input.text);
  const revisedResult = () => revisionQuestion
    ? resolveRevisedNotice([...revisionPosts.values()], [input.text, scope?.label].filter(Boolean).join(" "), checkedAt)
    : undefined;
  let nextCandidates = false;
  const searchCampus = async (term: string, more=false) => {
    const key = normalized(term) + (more ? " #more" : "");
    if (!campus || !term || campusQueries.has(key) || campusQueries.size >= 2) return false;
    campusQueries.add(key);
    const localSources = await campus.search(term, signal, term, {
      exclude: used, listCandidates: revisionQuestion, keyword: seasonal?.keyword ?? program?.topic,
      accepts: seasonal ? ({ title }) => sameSeasonalNoticeTitle(title, seasonal) : scope ? ({ title })=>sameAcademicNoticeTitle(title,scope) : program ? ({title})=>program.accepts(title) : undefined,
    });
    nextCandidates = Boolean(localSources.more);
    for (const post of localSources.recentPosts ?? []) {
      if (guard.validTitle(post.title) && (!seasonal || sameSeasonalNoticeTitle(post.title, seasonal))&&(!program||program.accepts(post.title))) revisionPosts.set(post.url, post);
    }
    const previous = bundles.length;
    for (const bundle of scopedBundles(localSources.bundles)) {
      if (!used.has(bundle.url)) { bundles.push(bundle); used.add(bundle.url); }
    }
    if (scope && !url) bundles.splice(0,bundles.length,...academicNoticeBundles(bundles,scope));
    if (localSources.note) notes.push(localSources.note);
    return bundles.length > previous;
  };
  await searchCampus(query);
  const revised = revisedResult();
  if (revised) return revised;
  if (!fixedScope && !bundles.some(bundle => bundle.passages.some(passage => passage.kind === "official"))) {
    await searchCampus(plan.alternateQuery);
    const revised = revisedResult();
    if (revised) return revised;
  }
  let searches = 0;
  const search = async (query: string) => {
    query = fixedScope?.query ?? query;
    if (!query || searches >= 2 || !useWebSearch) return false;
    searches++;
    const candidateHits = await providers.search(campus ? `남서울대학교 ${query}` : query, signal);
    const hits = campus ? candidateHits.filter(hit => officialCampusUrl(hit.url)&&(!program||program.accepts(hit.title))) : candidateHits;
    const sourceReader: Reader = campus ? {
      ...reader,
      async read(address, title, abort) {
        const location = noticeLocation(address);
        const htmlLocation = htmlNoticeLocation(address);
        if (!location && !htmlLocation) return reader.read(address, title, abort);
        try {
          if (htmlLocation) return (await readHtmlNotice(htmlLocation.board, htmlLocation.id, reader, abort)).bundle;
          return location ? (await readNsuNotice(location.board, location.id, reader, abort)).bundle : null;
        }
        catch { abort.throwIfAborted(); return null; }
      },
    } : reader;
    const gathered = await collect(sourceReader, hits, signal, used, 4);
    const found = scopedBundles(gathered);
    bundles.push(...found);
    return found.length > 0;
  };
  if (!bundles.some(bundle => bundle.passages.some(passage => passage.kind === "official"))) {
    try { await search(plan.query); }
    catch (error) { signal.throwIfAborted(); if (!campus) throw error; notes.push("보완 검색을 받지 못해 확인한 학교 자료를 표시했어요."); }
  }
  if (fixedScope && !bundles.length) {
    const reason = "해당 학기의 공식 공지를 확보하지 못해 확인 결과를 확정하지 못했어요.";
    return {
      kind: "notice", title: [fixedScope.label, scope ? scope.topic + " 확인" : "공지 확인"].filter(Boolean).join(" "), checkedAt,
      items: plan.items.map(item => ({ ...item, status: "unknown", reason, evidence: [] })),
      conditions: [], notes,
    };
  }

  const titleFor = (evidence: Evidence[]) => evidence[0]?.title || plan.title;
  const scheduleQuestion = input.kind === "text" && !input.verify && requestsNoticePeriod(input.text);
  const candidateDates = () => scheduleEvidence(bundles, input.text, url ?? undefined);
  const computeSchedule = () => scheduleQuestion ? groundNoticePeriod(input.text, candidateDates(), checkedAt) : undefined;
  let schedule = computeSchedule();
  if (!fixedScope && !schedule && scheduleQuestion) {
    const added = await searchCampus(plan.alternateQuery);
    const revised = revisedResult();
    if (revised) return revised;
    if (added) schedule = computeSchedule();
  }
  const addNotes = () => [...new Set([...notes, ...bundles.flatMap(bundle => bundle.notices)])].slice(0, 10);
  if (schedule && !questionsOutsideDates.test(input.text) && !planQuestion(input.text).fields.some(f=>f!=="신청 기간")) {
    return { kind: "notice", title: titleFor(schedule.evidence), checkedAt, items: [], conditions: [], schedule, notes: addNotes() };
  }

  const assess = async () => {
    const terms = [fixedScope?.query ?? "", plan.title, ...(plainCampusQuestion ? planQuestion(input.text).fields : []), ...fields.map(field => field.label),
      ...plan.items.flatMap(item => [item.label, item.claim])].join(" ");
    const context = await researchContext(bundles, [...local, ...privateExtra], terms, 18, "신청 대상 마감 접수 기간 자격 제출", run);
    const checkedImages: Evidence[] = bundles.flatMap(bundle => bundle.passages
      .filter(passage => passage.ocrDeadlineLines?.length || passage.pdfOcrField)
      .map(({ text, ...passage }) => ({ ...passage, quote: text })));
    const output = await providers.ask(noticeAssessment({
      checkedAt, requestedFields: fields.map(f => f.label), items: plan.items, sourceKind: input.kind,
      postedOn: input.postedOn ?? null, ...context.data,
    }), noticeAssessmentSchema, signal, 3600);
    const items: Claim[] = plan.items.filter(item => !schedule || !/^(?:신청|모집|접수|복학|수강\s*신청)?\s*(?:일정|기간|시작(?:일시|일)?|마감(?:일시|일| 시각)?)$/.test(item.label)).map(item => {
      const checked = output.items.find(value => value.id === item.id);
      const evidence = checkedRefs(checked?.refs ?? [],context.passages,input.text);
      const relativeDate = needsDate && /마감|일시|접수\s*(일|기간)|날짜/.test(item.label);
      const compareRevisions = /연장|정정|변경|최종|마감/.test(input.text) && bundles.some(bundle => /연장|정정|변경/.test(bundle.title));
      const authoritative = compareRevisions && !/복학|수강/.test(input.text) ? candidateDates() : [];
      const grounded = !relativeDate && groundNoticeDeadline(item, input.text, [...evidence, ...checkedImages, ...authoritative], plan.items.length === 1);
      if (grounded) return { ...item, status: grounded.status, reason: grounded.reason, evidence: grounded.evidence ?? evidence };
      if (input.kind === "text" && !input.verify && /대상|자격/.test(item.label)) {
        const eligibility = scannedEligibility(bundles, input.text);
        if (eligibility) return { ...item, status: "supported", reason: eligibility.pdfOcrField.value, evidence: [eligibility] };
      }
      // A start condition can be supported independently. Only a question
      // about a full interval or its current status requires both endpoints.
      const wholePeriod = /(?:신청|접수)\s*(?:가능|여부|상태)|기간|일정|시작.*(?:마감|끝|종료)/.test(item.label);
      if (!schedule && scheduleQuestion && wholePeriod) {
        return { ...item, status: "unknown", reason: "해당 신청의 시작과 마감을 같은 공식 일정에서 확인하지 못했어요.", evidence };
      }
      const official = evidence.filter(ref=>ref.kind==="official" && !ref.extraction);
      const conflict=conflictingProofs(official,context.passages);
      if (conflict.length && !relativeDate) return {...item,status:"conflict",reason:"같은 항목의 값이 달라 하나로 정할 수 없어요. 두 근거의 적용 대상을 확인해 주세요.",evidence:conflict};
      const independent = official.length>0;
      const proofCount = new Set(official.map(ref => `${ref.url}:${ref.page ?? "web"}:${ref.quote}`)).size;
      const status = !independent || relativeDate || (checked?.status === "conflict" && proofCount < 2) ? "unknown" : checked?.status ?? "unknown";
      const checkedAnswer = status !== "unknown" && status !== "conflict"
        ? reviewText(item.label,checked?.reason ?? "",official) : undefined;
      if (status !== "unknown" && status !== "conflict" &&
        (!checkedAnswer ||
        (status==="supported" && input.verify && !/[?？]|인가요|있나요|알려/.test(item.claim) &&
          !reviewText("",item.claim,official)))) {
        return {...item,status:"unknown",reason:"답변의 조건이나 수치가 원문과 일치하는지 확인하지 못했어요.",evidence};
      }
      const unconfirmed = evidence.some(ref => ref.extraction === "ocr") ? "자동 인식한 문구에서 답변을 확정하지 못했어요. 공식 원문을 확인해 주세요." : "공개 원문에서 확인하지 못했어요.";
      // A conflicting pair establishes uncertainty, not the model's preferred answer.
      if (status === "conflict") return { ...item, status, reason: "공식 자료의 안내가 서로 달라요. 각 자료의 적용 시점과 대상을 확인해 주세요.", evidence: official };
      const reason = relativeDate ? "원래 게시일을 알아야 날짜를 확인할 수 있어요." : status === "unknown" ? unconfirmed : checked?.reason || "근거를 확인할 수 없어요.";
      return { ...item, status, reason, evidence: checkedAnswer?.section.evidence ?? evidence };
    });
    const officialConditions = output.conditions.flatMap(condition => {
      const { ref, ...structured } = condition;
      const [proof] = checkedRefs([ref], context.passages, input.text);
      return proof?.kind === "official" && !proof.extraction && !conflictingProofs([proof],context.passages).length ? [{ ...structured, evidence: proof } as Eligibility] : [];
    });
    const reliable = officialConditions.length === output.conditions.length &&
      officialConditions.every(verifiedCondition) && !officialConditions.some(condition =>
        officialConditions.some(other => other.kind === condition.kind && other.value !== condition.value));
    const conditions = reliable ? officialConditions.filter((condition, i, all) =>
      all.findIndex(other => other.kind === condition.kind) === i) : [];
    const link = context.links.get(output.applyLinkId);
    const applyUrl = link?.kind === "page" && (officialCampusUrl(link.publisherUrl) || sourceTier(link.publisherUrl) === "institutional") &&
      /신청|접수|지원|등록|apply|register|submission/i.test(link.label) ? link.url : undefined;
    return { items:accountForFields(items,fields), conditions, applyUrl, followUp: output.followUp };
  };
  let assessed = await assess();
  const incomplete = () => !assessed.items.length || assessed.items.some(item => item.status === "unknown" || item.status === "conflict");
  let rechecked = false;
  if (incomplete() && (nextCandidates || !fixedScope)) {
    const added = nextCandidates ? await searchCampus(query,true) : await searchCampus(assessed.followUp || plan.alternateQuery);
    const revised = revisedResult();
    if (revised) return revised;
    if (added) {
      rechecked = true;
      try { schedule = computeSchedule(); assessed = await assess(); }
      catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof AppError)) throw error;
        notes.push("추가 검증을 마치지 못해 처음 대조한 결과만 표시했어요.");
      }
    }
  }
  if (!rechecked && incomplete()) {
    const query = assessed.followUp || plan.alternateQuery;
    if (query && searches < 2 && normalized(query) !== normalized(searches ? plan.query : "")) {
      try {
        if (await search(query)) { schedule = computeSchedule(); assessed = await assess(); }
      } catch { signal.throwIfAborted(); notes.push("추가 조사 결과를 받지 못해 먼저 확인한 근거를 표시했어요."); }
    }
  }
  const primary = assessed.items.flatMap(item => item.evidence).find(e => e.kind === "official");
  const title = schedule ? titleFor(schedule.evidence) : primary?.title || documentTitle || "공지 확인 결과";
  return { kind: "notice", title, checkedAt, items: assessed.items, conditions: assessed.conditions,
    applyUrl: assessed.applyUrl, schedule, notes: addNotes() };
}
