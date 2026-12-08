import { normalized, safeWebUrl } from "../../lib/verification.ts";
import { sourcePriority } from "../../lib/source-policy.ts";
import { campusSourceTier as sourceTier } from "./campus-source-policy.ts";
import { noticeAssessmentSchema, noticePlanSchema } from "./contracts.ts";
import type { Claim, Eligibility, Evidence, NoticeInput, NoticeResult } from "./contracts.ts";
import { checkRef, selectContext, userPassages } from "./documents.ts";
import type { Bundle, Reader } from "./documents.ts";
import { noticeAssessment, noticePlan } from "./prompts.ts";
import { AppError } from "./providers.ts";
import type { Hit, Providers } from "./providers.ts";
import type { CampusCatalog } from "./campus-catalog.ts";
import { noticeLocation, readNsuNotice } from "./nsu-source.ts";
import { htmlNoticeLocation, readHtmlNotice } from "./campus-html-boards.ts";
import { officialCampusUrl } from "./campus-info-sources.ts";
import { groundNoticeDeadline, groundNoticePeriod, noticeTopicMatches, requestsNoticePeriod } from "./notice-deadline.ts";
import { academicNoticeBundles, academicNoticeLabel, academicNoticeRequest } from "./academic-notices.ts";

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
      if (passage.kind !== "official" || (passage.extraction === "ocr" && !passage.ocrDeadlineLines?.length)) return [];
      const { text, ...proof } = passage;
      return [{ ...proof, publisherUrl: proof.publisherUrl ?? bundle.url, quote: text } satisfies Evidence];
    }));
}

const questionsOutsideDates = /방법|어떻게|대상|조건|절차|링크|제출물|제출\s*서류|등록금/;

export async function readExplicitExtendedDeadline(
  campus: Pick<CampusCatalog, "search">, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(),
): Promise<NoticeResult | undefined> {
  if (input.kind !== "text" || input.verify || input.attachment || questionsOutsideDates.test(input.text)) return undefined;
  const period = /(20\d{2})\s*(?:학년도|년)?\s*((?:여름|겨울)방학)/.exec(input.text);
  if (!period || !/국가\s*근로/.test(input.text) || !/연장/.test(input.text) || !/마감|언제\s*까지/.test(input.text) ||
    /원래|당초|연장\s*(?:전|되기\s*전)|시작|언제\s*부터|맞(?:아|나요|는지)|사실|진짜/.test(input.text)) return undefined;
  const [, year, season] = period;
  const found = await campus.search("국가근로 " + year + " " + season + " 연장", signal);
  const evidence = scheduleEvidence(found.bundles, input.text)
    .filter(proof => proof.extraction === "ocr" && proof.title.includes(season) && proof.title.includes(year));
  const item = { id: "1", label: "신청 마감", claim: "연장 공지의 최종 신청 마감" };
  const deadline = groundNoticeDeadline(item, input.text, evidence, true);
  if (deadline?.status !== "supported" || !deadline.evidence?.length) return undefined;
  return {
    kind: "notice", title: deadline.evidence[0].title, checkedAt, conditions: [],
    items: [{ ...item, status: deadline.status, reason: deadline.reason, evidence: deadline.evidence }],
    notes: [...new Set([...(found.note ? [found.note] : []), ...found.bundles.flatMap(bundle => bundle.notices)])].slice(0, 10),
  };
}

export async function readExplicitSchoolSchedule(
  campus: Pick<CampusCatalog, "search">, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(),
): Promise<NoticeResult | undefined> {
  if (input.kind !== "text" || input.verify || input.attachment || questionsOutsideDates.test(input.text) ||
    /맞(?:아|나요|는지)|사실|진짜|상담|필요|수강\s*신청도|언제까지.{0,10}어디/.test(input.text)) return undefined;
  const scope = academicNoticeRequest(input.text, checkedAt);
  if (!scope || (!requestsNoticePeriod(input.text) && scope.topic !== "복학")) return undefined;
  const found = await campus.search(scope.query, signal);
  const candidates = academicNoticeBundles(found.bundles, scope);
  const label = academicNoticeLabel(scope, candidates[0]);
  const scopedQuestion = [input.text, label].filter(Boolean).join(" ");
  const schedule = groundNoticePeriod(scopedQuestion, scheduleEvidence(candidates, input.text), checkedAt);
  if (!schedule && scope.topic !== "복학") return undefined;
  const officialLinks = candidates.flatMap(bundle => bundle.passages[0] ? [{
    kind: "official" as const, url: bundle.url, title: bundle.title, quote: bundle.title,
  }] : []);
  return {
    kind: "notice", title: schedule?.evidence[0]?.title ?? [label, scope.topic + " 일정"].filter(Boolean).join(" "), checkedAt,
    items: [], conditions: [],
    schedule: schedule ?? { status: candidates.length ? "신청 기간 확인 필요" : "공식 공지 확인 필요", evidence: officialLinks },
    notes: [...new Set([...(schedule ? [] : ["해당 학기의 공식 신청 기간을 확정하지 못했어요."]),
      ...(found.note ? [found.note] : []), ...candidates.flatMap(bundle => bundle.notices)])].slice(0, 10),
  };
}

export async function runNotice(reader: Reader, providers: Providers, input: NoticeInput, signal: AbortSignal, checkedAt = new Date().toISOString(), campus?: Pick<CampusCatalog, "direct" | "search">, useWebSearch = true): Promise<NoticeResult> {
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

  const needsDate = input.kind === "kakao" && !input.postedOn && /이번\s*주|이번\s*금요일|다음\s*주|오늘|내일|모레/.test(input.text);
  if (input.kind === "kakao") {
    const descriptions = { direct: "직접 본 공지", forwarded: "전달본", unknown: "게시 경로 모름" };
    notes.push(`사용자 제공 카카오톡 공지 · ${descriptions[input.seen]}`);
  }
  if (needsDate) notes.push("원래 게시일이 없어서 공지의 상대 날짜를 확인할 수 없어요.");

  const documentTitle = bundles[0]?.title;
  const source = url ? [documentTitle, ...selectContext(bundles, [], documentTitle ?? "", 6).passages.values()].map(item => typeof item === "string" ? item : item?.text).filter(Boolean).join("\n") || url : input.text;
  const plan = await providers.ask(noticePlan(`${source.slice(0, 7500)}\n${local.slice(0, 2).map(passage => passage.text).join("\n")}`), noticePlanSchema, signal);
  const privateExtra = input.kind === "kakao" ? userPassages(input.text, "사용자 제공 카카오톡 공지") : [];
  const scope = campus && input.kind === "text" && !input.attachment ? academicNoticeRequest(input.text, checkedAt) : undefined;
  const query = scope?.query ?? plan.query;
  if (campus && query) {
    const localSources = await campus.search(query, signal);
    for (const bundle of scope ? academicNoticeBundles(localSources.bundles, scope) : localSources.bundles) {
      if (!used.has(bundle.url)) { bundles.push(bundle); used.add(bundle.url); }
    }
    if (localSources.note) notes.push(localSources.note);
  }
  let searches = 0;
  const search = async (query: string) => {
    query = scope?.query ?? query;
    if (!query || searches >= 2 || !useWebSearch) return false;
    searches++;
    const candidateHits = await providers.search(campus ? `남서울대학교 ${query}` : query, signal);
    const hits = campus ? candidateHits.filter(hit => officialCampusUrl(hit.url)) : candidateHits;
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
    const found = scope ? academicNoticeBundles(gathered, scope) : gathered;
    bundles.push(...found);
    return found.length > 0;
  };
  if (!bundles.some(bundle => bundle.passages.some(passage => passage.kind === "official"))) {
    try { await search(plan.query); }
    catch (error) { signal.throwIfAborted(); if (!campus) throw error; notes.push("보완 검색을 받지 못해 확인한 학교 자료를 표시했어요."); }
  }
  if (scope && !bundles.length) {
    const reason = "해당 학기의 공식 공지를 확보하지 못해 확인 결과를 확정하지 못했어요.";
    return {
      kind: "notice", title: [scope.label, scope.topic + " 확인"].filter(Boolean).join(" "), checkedAt,
      items: plan.items.map(item => ({ ...item, status: "unknown", reason, evidence: [] })),
      conditions: [], notes,
    };
  }

  const titleFor = (evidence: Evidence[]) => evidence[0]?.title || plan.title;
  const scheduleQuestion = input.kind === "text" && !input.verify && requestsNoticePeriod(input.text);
  const candidateDates = () => scheduleEvidence(bundles, input.text, url ?? undefined);
  const computeSchedule = () => scheduleQuestion ? groundNoticePeriod(input.text, candidateDates(), checkedAt) : undefined;
  let schedule = computeSchedule();
  if (!scope && !schedule && scheduleQuestion && campus && plan.alternateQuery && normalized(plan.alternateQuery) !== normalized(plan.query)) {
    const additional = await campus.search(plan.alternateQuery, signal);
    for (const bundle of additional.bundles) {
      if (!used.has(bundle.url)) { bundles.push(bundle); used.add(bundle.url); }
    }
    schedule = computeSchedule();
  }
  const addNotes = () => [...new Set([...notes, ...bundles.flatMap(bundle => bundle.notices)])].slice(0, 10);
  if (schedule && !questionsOutsideDates.test(input.text)) {
    return { kind: "notice", title: titleFor(schedule.evidence), checkedAt, items: [], conditions: [], schedule, notes: addNotes() };
  }

  const assess = async () => {
    const context = selectContext(bundles, [...local, ...privateExtra], [plan.title, ...plan.items.map(item => item.label)].join(" "), 18);
    const checkedImages: Evidence[] = bundles.flatMap(bundle => bundle.passages
      .filter(passage => passage.ocrDeadlineLines?.length)
      .map(({ text, ...passage }) => ({ ...passage, quote: text })));
    const output = await providers.ask(noticeAssessment({ items: plan.items, sourceKind: input.kind, postedOn: input.postedOn ?? null, ...context.data }), noticeAssessmentSchema, signal, 3600);
    const items: Claim[] = plan.items.filter(item => !schedule || !/^(?:신청|모집|접수|복학|수강\s*신청)?\s*(?:일정|기간|시작(?:일시|일)?|마감(?:일시|일| 시각)?)$/.test(item.label)).map(item => {
      const checked = output.items.find(value => value.id === item.id);
      const evidence = (checked?.refs ?? []).flatMap(ref => checkRef(ref, context.passages) ?? []);
      const relativeDate = needsDate && /마감|일시|접수\s*(일|기간)|날짜/.test(item.label);
      const compareRevisions = /연장|정정|변경|최종|마감/.test(input.text) && bundles.some(bundle => /연장|정정|변경/.test(bundle.title));
      const authoritative = compareRevisions && !/복학|수강/.test(input.text) ? candidateDates() : [];
      const grounded = !relativeDate && groundNoticeDeadline(item, input.text, [...evidence, ...checkedImages, ...authoritative], plan.items.length === 1);
      if (grounded) return { ...item, status: grounded.status, reason: grounded.reason, evidence: grounded.evidence ?? evidence };
      if (!schedule && scheduleQuestion && /(?:신청|접수)\s*(?:가능|여부|상태)|시작|기간|일정/.test(item.label)) {
        return { ...item, status: "unknown", reason: "해당 신청의 시작과 마감을 같은 공식 일정에서 확인하지 못했어요.", evidence };
      }
      const independent = evidence.some(ref => ref.kind === "official" && !ref.extraction) || evidence.some(ref => ref.kind === "source" && ref.url && sourceTier(ref.url) === "unclassified" && bundles.some(bundle => bundle.url === (ref.publisherUrl ?? ref.url) && bundle.title.includes(plan.title)));
      const proofCount = new Set(evidence.map(ref => `${ref.url}:${ref.page ?? "web"}:${ref.quote}`)).size;
      const status = !independent || relativeDate || (checked?.status === "conflict" && proofCount < 2) ? "unknown" : checked?.status ?? "unknown";
      const unconfirmed = evidence.some(ref => ref.extraction === "ocr") ? "공식 이미지에서 자동 인식한 문구예요. 정확한 내용은 해당 이미지를 확인해 주세요." : "공개 원문에서 확인하지 못했어요.";
      const reason = relativeDate ? "원래 게시일을 알아야 날짜를 확인할 수 있어요." : status === "unknown" && !independent ? unconfirmed : checked?.reason || "근거를 확인할 수 없어요.";
      return { ...item, status, reason, evidence };
    });
    const officialConditions = output.conditions.flatMap(condition => {
      const { ref, ...structured } = condition;
      const proof = checkRef(ref, context.passages);
      return proof?.kind === "official" && !proof.extraction ? [{ ...structured, evidence: proof } as Eligibility] : [];
    });
    const conditions = officialConditions.filter(condition => !officialConditions.some(other => other.kind === condition.kind && other.value !== condition.value))
      .filter((condition, i, all) => all.findIndex(other => other.kind === condition.kind) === i);
    const link = context.links.get(output.applyLinkId);
    const applyUrl = link?.kind === "page" && (officialCampusUrl(link.publisherUrl) || sourceTier(link.publisherUrl) === "institutional") &&
      /신청|접수|지원|등록|apply|register|submission/i.test(link.label) ? link.url : undefined;
    return { items, conditions, applyUrl, followUp: output.followUp };
  };
  let assessed = await assess();
  if (assessed.items.some(item => item.status === "unknown" || item.status === "conflict")) {
    const query = assessed.followUp || plan.alternateQuery;
    if (query && searches < 2 && normalized(query) !== normalized(searches ? plan.query : "")) {
      try {
        if (await search(query)) { schedule = computeSchedule(); assessed = await assess(); }
      } catch { signal.throwIfAborted(); notes.push("추가 조사 결과를 받지 못해 먼저 확인한 근거를 표시했어요."); }
    }
  }
  return { kind: "notice", title: schedule ? titleFor(schedule.evidence) : plan.title, checkedAt, items: assessed.items, conditions: assessed.conditions, applyUrl: assessed.applyUrl, schedule, notes: addNotes() };
}
