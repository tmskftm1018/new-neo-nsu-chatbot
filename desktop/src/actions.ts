import {recordCoverage,reconcileFields} from "./field-review.ts";
import {createAutoNotices} from "./auto-notices.ts";
import {groundedSlots} from "./notice-slots.ts";
import {inQuestionTurn, intentOf} from "./turn-plan.ts";
import {localEditionAnswer} from "./local-edition-action.ts";
import type {LocalEditionCapability} from "./local-edition-action.ts";
import {extractUnifiedProofs} from "./unified-evidence.ts";
import {planUnified,runUnified} from "./unified-engine.ts";
import type {UnifiedExtractor} from "./unified-engine.ts";
import {unifiedPilotEnabled} from "./unified-contract.ts";
import { verifyPublicationClaims } from "./precise-answer.ts";
import { identifiableSlots, missingSlots, publicationStatus } from "./notice-slots.ts";
import { completeSchoolAnswer, coveredEvent, recoverNamedExcerpts, recoverPartialPublication } from "./answer-completion.ts";
import { createRequestWindow } from "./providers.ts";
import { readEventFacts, requestedFacts } from "./event-facts.ts";
import {createRowMemo, multiPart, selectArticleRows, verifiedBody} from "./article-rows.ts";
import { readNoticeDetails } from "./notice-details.ts";
import { createAgencyMemo } from "./agency-memo.ts";
import { supplementFromAgency } from "./agency-research.ts";
import type { Bundle, Passage, Reader } from "./documents.ts";
import { createVectorSearch } from "./semantic-search.ts";
import { investigation } from "./investigation.ts";
import { readApplicationBrief } from "./application-brief.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { safeWebUrl } from "../../lib/verification.ts";
import { noticeInputSchema, settingsSchema } from "./contracts.ts";
import { canContinue, resolveTurn } from "./conversation.ts";
import type { Evidence, HistoryItem, Outcome, ResearchStats } from "./contracts.ts";
import { readExplicitExtendedDeadline, readExplicitSchoolSchedule, runNotice } from "./agent.ts";
import { publicHtml, publicPdf, reader } from "./documents.ts";
import { sampleCampusInfo, sampleNotice } from "./fixtures.ts";
import { AppError, ModelUnavailableError, createProviders } from "./providers.ts";
import type { Providers } from "./providers.ts";
import type { ContextStore } from "./store.ts";
import { createCampusCatalog } from "./campus-catalog.ts";
import { isNoticeRequest, privateCampusRecordAnswer, readLatestScopedNotices, readStoredCampusGuide, runCampusInfo } from "./campus-info.ts";
import { createCampusInfoSources, officialCampusUrl } from "./campus-info-sources.ts";
import { readableCampusHistory } from "./campus-info-history.ts";
import { readWorkStudyApplication } from "./work-study-application.ts";
import { readExplicitRevisedNotice } from "./notice-revisions.ts";
import { readGraduateAdmissions } from "./graduate-admissions.ts";

type Handler = (...input: unknown[]) => Promise<unknown> | unknown;

export function createActions(store: Omit<ContextStore, "readStore">, directory?: string, providersFor = createProviders,
  sources?: { catalog: ReturnType<typeof createCampusCatalog>; guides: ReturnType<typeof createCampusInfoSources>; agencyReader?: Pick<Reader,"read">; unifiedExtractor?: UnifiedExtractor; localEdition?:LocalEditionCapability }) {
  const { addHistory, connection, credentials, history, removeHistory, updateSettings } = store;
  const catalog = sources?.catalog ?? createCampusCatalog(directory, reader, undefined,()=>auto?.prepared()??[]);
  const guideIndex = sources?.guides ?? createCampusInfoSources(reader, undefined, directory);
  const vectorSearch = directory ? createVectorSearch(directory) : undefined;
  const handlers = new Map<string, Handler>();
  const allowedDocumentLinks = new Map<string, Set<number>>();
  let active: AbortController | null = null;
  let progress: ResearchStats | null = null;
  let started = 0;
  const agencyMemo=createAgencyMemo();
  const rowMemo=createRowMemo();
  let geminiRetryAt = 0;
  let unavailableUntil = 0;
  const reserveGemini=createRequestWindow();
  const auto=directory?createAutoNotices(directory,{
    idle:()=>!active&&Date.now()>=Math.max(geminiRetryAt,unavailableUntil),
    connection, provider:async()=>providersFor(await credentials(false)),
    reserve:model=>!reserveGemini(model)?.wait
  }):undefined;
  const snapshot = () => progress ? { ...progress, elapsed: Date.now() - started } : null;

  function handle(action: string, callback: Handler) { handlers.set(action, callback); }

  function linksOf(result: HistoryItem["result"]) {
    const proof = (item: Evidence) => [{ url: item.url, page: item.page }, { url: item.publisherUrl }];
    const external = result.agencyGuide?.evidence.flatMap(proof) ?? [];
    if (result.kind === "campus-info") return [...external, ...result.sources, ...result.sections.flatMap(section => section.evidence.flatMap(proof)),
      ...(result.guidePages ?? []).map(entry => ({ url: entry.url, page: entry.pdf ? entry.page : undefined }))];
    return [
      ...external, ...result.items.flatMap(item => item.evidence.flatMap(proof)), ...result.conditions.flatMap(condition => proof(condition.evidence)), { url: result.applyUrl },
      ...(result.schedule?.evidence.flatMap(proof) ?? []),
    ];
  }

  function allowLinks(result: HistoryItem["result"]) {
    for (const item of linksOf(result)) {
      const url = item.url ? safeWebUrl(item.url) : null;
      if (!url) continue;
      const pages = allowedDocumentLinks.get(url) ?? new Set<number>();
      if ("page" in item && item.page) pages.add(item.page);
      allowedDocumentLinks.set(url, pages);
    }
    while (allowedDocumentLinks.size > 600) {
      const first = allowedDocumentLinks.keys().next();
      if (first.done) break;
      allowedDocumentLinks.delete(first.value);
    }
  }

  async function research<T>(run: (signal: AbortSignal) => Promise<T>) {
    if (active) throw new AppError("진행 중인 조사부터 끝내거나 중단해 주세요.");
    auto?.interrupt();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new AppError("조사 시간이 길어졌어요. 조건을 좁혀 다시 시도해 주세요.")), 130_000);
    active = controller;
    try { return await run(controller.signal); }
    finally { clearTimeout(timer); active = null; progress = null; }
  }

  async function save(result: HistoryItem["result"], privateInput = false, turn?: HistoryItem["turn"]): Promise<HistoryItem> {
    const id = randomUUID();
    allowLinks(result);
    const persisted = privateInput && result.kind === "notice" ? {
      ...result,
      title: "사용자 제공 공지 조사",
      items: result.items.map(item => ({ ...item, claim: "", reason: "", evidence: item.evidence.filter(proof => proof.kind !== "user") })),
      notes: ["기록에는 공식 조사 결과만 저장했어요."],
    } : result;
    const stats = snapshot();
    const metadata = { ...(turn && !privateInput ? { turn } : {}), ...(stats ? { stats: { ...stats, stage: "완료" } } : {}) };
    await addHistory({ id, result: persisted, ...metadata });
    return { id, result, ...metadata };
  }

  function registerActions() {
    handle("progress", snapshot);
    handle("settings", connection);
    handle("save-settings", async input => {
      const settings = settingsSchema.parse(input);
      const response = await updateSettings(settings);
      agencyMemo.clear();
      rowMemo.clear();
      if (settings.gemini !== undefined || settings.model) geminiRetryAt = unavailableUntil = 0;
      return response;
    });
    handle("history", () => {
      const items = history().map(item => item.result.kind === "campus-info" ? { ...item, result: readableCampusHistory(item.result) } : item);
      for (const { result } of items) allowLinks(result);
      return items;
    });
    handle("remove", async id => { await removeHistory(z.string().uuid().parse(id)); agencyMemo.clear(); rowMemo.clear(); return null; });
    handle("auto-notices", async raw=>{
      if(!auto)throw new AppError("로컬 앱에서만 사용할 수 있어요.");
      const cmd=z.union([z.enum(["pulse","pause","resume","refresh"]),z.literal(0),z.literal(3),z.literal(6),z.literal(12)]).parse(raw);
      const status=await auto.command(cmd);
      for(const p of status.previews)allowedDocumentLinks.set(p.url,new Set());
      return status;
    });
    handle("campus-status", () => catalog.status());
    handle("refresh-campus", raw => {
      const task = z.enum(["bodies", "images"]).optional().parse(raw);
      return research(signal => catalog.refresh(signal, { task }));
    });
    handle("guide-coverage", raw => {
      const task = z.enum(["scan", "read", "retry"]).optional().parse(raw);
      return task ? research(signal => guideIndex.updateCoverage(task, signal)) : guideIndex.coverageStatus();
    });
    handle("notice", raw => inQuestionTurn(()=>research(async signal => {
      const rawInput = noticeInputSchema.parse(raw);
      const stats: ResearchStats = { stage: "질문을 분석하고 있어요", boards: 0, pages: 0, modelCalls: 0, webCalls: 0, elapsed: 0 };
      const timings={school:0,agency:0,model:0};
      stats.timings=timings;
      // The normal desktop startup does not inject this capability. An
      // explicitly admitted developer archive turn never creates the search
      // or provider clients, and must not fall back to a live question.
      if(sources?.localEdition){
        const archive=localEditionAnswer(sources.localEdition,rawInput,new Date().toISOString());
        if(archive){
          signal.throwIfAborted();
          progress=stats;
          started=Date.now();
          return save(archive);
        }
      }
      const run = investigation(stats, vectorSearch?.(signal,state=>{stats.embedding=state;}));
      progress = stats;
      started = Date.now();
      const previous = rawInput.previousId && canContinue(rawInput) ? history().find(item => item.id === rawInput.previousId) : undefined;
      if (rawInput.previousId && !previous) throw new AppError("이전 질문을 찾을 수 없어요. 새 질문으로 다시 보내 주세요.");
      const turn = canContinue(rawInput) ? { question: rawInput.text, ...resolveTurn(rawInput.text, previous) } : undefined;
      const input = { ...rawInput, text: turn?.resolved ?? rawInput.text };
      let configured: Promise<Providers> | undefined;
      // Do not retry an overloaded model in another phase of this turn.
      let degraded = Date.now()<unavailableUntil;
      const busy="Gemini가 일시적으로 응답하지 않아 학교 원문에서 확인한 내용만 보여드려요.";
      if(degraded)stats.modelNotice=busy;
      const connected = () => configured ??= credentials().then(providersFor).then(provider => {
        provider.onUsage = n => { stats.tokens = (stats.tokens ?? 0) + n; };
        return provider;
      });
      const providers: Providers = {
        async ask(...args) {
          if(degraded)throw new ModelUnavailableError(busy);
          if(!connection().gemini)throw new ModelUnavailableError("Gemini가 연결되지 않아 공식 원문에서 확인한 내용만 보여드려요.");
          if (Date.now() < geminiRetryAt) throw new ModelUnavailableError("Gemini 사용 한도로 잠시 요청을 쉬고 있어요. 확인할 수 있는 공식 자료를 먼저 보여드려요.");
          const provider = await connected();
          args[2].throwIfAborted();
          const window=reserveGemini(connection().model);
          if(window){
            stats.recentRequests=window.used;
            if(window.wait){
              const message="최근 60초간 앱에서 Gemini 요청 한도 15회에 도달해 추가 호출을 쉬고 있어요. 약 "+window.wait+"초 후 다시 시도해 주세요.";
              stats.modelNotice=message;
              throw new ModelUnavailableError(message);
            }
          }
          stats.stage = args[0].startsWith("추가 조사 판단") ? "외부 기관 자료가 더 필요한지 판단하고 있어요" : args[0].startsWith("사용자가 확인하려는") ? "확인할 항목을 정리하고 있어요" : "답변과 인용 근거를 대조하고 있어요";
          const requestedAt=Date.now();
          if(args[0].startsWith("답변 누락 점검"))stats.stage="질문에서 빠진 답이 있는지 확인하고 있어요";
          if(args[0].startsWith("누락 항목 추가 조사"))stats.stage="추가 자료에서 빠진 항목을 확인하고 있어요";
          stats.modelCalls++;
          try { return await provider.ask(...args); }
          catch (error) {
            if(error instanceof ModelUnavailableError && /\((429|503)\)/.test(error.message)){
              stats.modelNotice=error.message;
              if(error.message.includes("(429)"))await auto?.onModelError(error).catch(()=>{});
            }
            if(error instanceof ModelUnavailableError && error.message.includes("(503)")){
              unavailableUntil=Date.now()+30_000;
              degraded=true;
              stats.modelNotice=busy;
            }
            if (error instanceof ModelUnavailableError && error.message.includes("사용 한도")) geminiRetryAt = Date.now() + 60_000;
            throw error;
          } finally { timings.model+=Date.now()-requestedAt; }
        },
        async search(...args) {
          const provider = await connected();
          stats.stage = "보충할 공식 자료를 검색하고 있어요";
          stats.webCalls++;
          return provider.search(...args);
        },
      };
      const images: Passage[] = [];
      const documents = new Map<string,Bundle>();
      const finalizePublic = (result:HistoryItem["result"], confidential=false) => {
        if(confidential)return result;
        const checked=verifyPublicationClaims(input,result,[...documents.values()]);
        if(checked!==result||checked.kind==="campus-info"&&checked.fieldChecks)
          recordCoverage(input.text,checked,stats);
        return checked;
      };
      const recoverLocal=async(result:HistoryItem["result"])=>{
        if(result.kind!=="campus-info"||!result.fieldChecks)return false;
        reconcileFields(input.text,result);
        if(!missingSlots(result).length)return false;
        return recoverPartialPublication({input,result,documents:[...documents.values()],
          catalog:campus,run,signal,remainingMs:130_000-(Date.now()-started)});
      };
      const finish = async (result: HistoryItem["result"], confidential = false, event = false) => {
        signal.throwIfAborted();
        const keys=connection();
        const retried=!confidential&&event&&await recoverLocal(result);
        const collected=[...documents.values()];
        if(!confidential&&input.kind==="text"&&!input.verify&&!input.attachment&&result.kind==="campus-info"&&
          (!result.sections.length||result.sections.every(s=>s.heading==="공식 원문 발췌"))){
          const status=publicationStatus(input.text,result.checkedAt,collected);
          if(status){
            timings.school=Date.now()-started;
            stats.completion={state:"incomplete",missing:0,filled:status.sections.length,searched:false};
            return save(finalizePublic(status),false,turn);
          }
        }
        if(!confidential)recoverNamedExcerpts(input,result,collected);
        if (!confidential && keys.gemini && !degraded && Date.now()>=geminiRetryAt) {
          if(event && coveredEvent(input.text,result,collected)){
            stats.completion={state:"verified",missing:0,filled:0,searched:false};
          }else{
            await completeSchoolAnswer({input,result,providers,catalog:campus,run,signal,
              documents:collected,remainingMs:130_000-(Date.now()-started)});
          }
        }
        signal.throwIfAborted();
        const schoolDone=Date.now();
        timings.school=schoolDone-started;
        if (!confidential && keys.gemini && !degraded && Date.now()>=geminiRetryAt) {
          await supplementFromAgency({ input, result, stats, signal, images, providers, tavily:keys.tavily,
            reader:sources?.agencyReader ?? reader, memo:agencyMemo, remainingMs:130_000-(Date.now()-started) });
        }
        signal.throwIfAborted();
        timings.agency=Date.now()-schoolDone;
        if(retried){
          recordCoverage(input.text,result,stats);
          if(stats.completion)stats.completion.searched=true;
        }
        return save(finalizePublic(result,confidential), confidential, turn);
      };
      const pages = new Set<string>();
      function track<T extends { bundles: Bundle[] }>(found: T) {
        for (const row of found.bundles) {
          if(documents.size<32 || documents.has(row.url))documents.set(row.url,row);
          if(!pages.has(row.url) && images.length<12) images.push(...row.passages.filter(p=>p.extraction==="ocr").slice(0,2));
          pages.add(row.url);
        }
        stats.pages = pages.size;
        return found;
      }
      const campus: typeof catalog = {
        ...catalog,
        async search(query, abort, scope, options) {
          stats.stage = stats.boards++ ? "다른 공지도 확인하고 있어요" : "학교 게시판과 첨부 자료를 찾고 있어요";
          return track(await catalog.search(query, abort, scope, { ...options, intent: turn?.resolved ?? query, run }));
        },
        async latest(query, abort) {
          const found = await catalog.latest(query, abort);
          if (found) { stats.boards++; track(found); }
          return found;
        },
      };
      const guides: typeof guideIndex = {
        ...guideIndex,
        async freshGuide(question,abort) {
          const saved=await guideIndex.freshGuide?.(question,abort);
          if(saved){
            stats.reused=(stats.reused??0)+1;
            track({bundles:[saved]});
          }
          return saved;
        },
        async search(query, abort) {
          stats.stage = "학교와 학과의 공식 자료를 읽고 있어요";
          return track(await guideIndex.search(query, abort, run));
        },
      };
      const privateRecord = privateCampusRecordAnswer(input);
      if (privateRecord) return save(privateRecord);
      const storedInput=intentOf(rawInput.text).storedOnly&&!intentOf(input.text).storedOnly?rawInput:input;
      const storedGuide=await readStoredCampusGuide(guides,storedInput,signal,undefined,campus);
      if(storedGuide){
        signal.throwIfAborted();
        timings.school=Date.now()-started;
        if(storedGuide.sections.length)stats.reused=(stats.reused??0)+1;
        if(input.attachment||input.kind==="kakao")storedGuide.question="저장된 공식 자료 확인";
        recordCoverage(storedInput.text,storedGuide,stats);
        return save(storedGuide,!!input.attachment||input.kind==="kakao",turn);
      }
      // Pilot eligibility is resolved before any guidance or publication IO.
      // Once admitted it returns its own proof-bounded result or abstention;
      // no legacy finalizer, second lookups or provider calls can rewrite it.
      const pilot=unifiedPilotEnabled()?planUnified(input,new Date().toISOString()):undefined;
      if(pilot){
        stats.stage="공식 원문에서 요청한 항목과 근거를 대조하고 있어요";
        const outcome=await runUnified(pilot,campus,sources?.unifiedExtractor??extractUnifiedProofs,signal);
        signal.throwIfAborted();
        stats.unified=outcome.trace;
        stats.completion={state:outcome.trace.missing?"incomplete":"verified",missing:outcome.trace.missing,
          filled:outcome.trace.citedSlots,searched:outcome.trace.retried};
        timings.school=Date.now()-started;
        return save(outcome.result,false,turn);
      }
      stats.stage = "질문에 맞는 공식 자료를 찾고 있어요";
      const graduate = await readGraduateAdmissions(input, publicHtml, reader, signal);
      if (graduate) return finish(graduate);
      const choose = input.kind==="text" && !input.attachment && !input.verify && multiPart(input.text);
      const compound = input.kind==="text" && (choose || requestedFacts(input.text).length>1);
      if (compound) {
        const now=new Date().toISOString();
        let selected:Awaited<ReturnType<typeof verifiedBody>>,excerpt=false;
        const verifyBody=async (article:Bundle)=>{
          const body=await verifiedBody(input.text,now,article,signal);
          if(body){
            reconcileFields(input.text,body);
            if(missingSlots(body).length)return;
            selected=body;
          }
          return body;
        };
        const facts = await readEventFacts(campus,input,signal,now,choose ? async (article,prior)=>{
          const body=await verifyBody(article);
          if(body)return body;
          if(prior && coveredEvent(input.text,prior,[article]))return;
          // Reuse selected lines only when the ordinary parser independently
          // resolves every requested field on the same current publication.
          if(auto&&identifiableSlots(input.text).length>=2){
            const local=groundedSlots(input.text,now,article);
            if(local&&!missingSlots(local).length&&!local.fieldChecks?.some(f=>f.state!=="verified")&&
              auto.covers(article,local.sections.map(s=>s.text))){
              selected=local;
              return local;
            }
          }
          if(connection().gemini&&!degraded&&Date.now()>=geminiRetryAt){
            try {
              const answer=await selectArticleRows(input.text,now,article,providers,signal,
                {memo:rowMemo,run,model:connection().model,recoverMissing:true});
              if(answer){selected=answer;return answer;}
              // An explicit abstention is different from an unavailable service.
              return;
            }catch(error){
              signal.throwIfAborted();
              if(!(error instanceof ModelUnavailableError || error instanceof z.ZodError))throw error;
            }
          }
          const local=await selectArticleRows(input.text,now,article,undefined,signal,{allowPartialLocal:true});
          selected=local;
          excerpt=!!local;
          return local;
        }:undefined,verifyBody);
        const directLocal=facts?.notes.some(n=>n.includes("직접 발췌"))??false;
        if(facts && (facts===selected||directLocal)){
          excerpt=excerpt||directLocal;
          const searched=await recoverLocal(facts);
          signal.throwIfAborted();
          if(stats.filesSkipped)facts.notes.push("게시글 본문에서만 확인했어요. 첨부파일은 열지 않았어요.");
          const unknown=missingSlots(facts);
          const filled=directLocal?identifiableSlots(input.text).filter(slot=>facts.sections.some(s=>slot.test(s.text))).length:facts.sections.length;
          const incomplete=excerpt||facts.notes.some(note=>note.startsWith("누락 후보를 원문에서 보완했어요."));
          stats.completion={state:incomplete?"incomplete":"verified",missing:unknown.length,filled,searched,
            ...(excerpt?{recovered:facts.sections.length}:{})};
          if(excerpt&&degraded)facts.notes.unshift(busy);
          timings.school=Date.now()-started;
          return save(finalizePublic(facts),false,turn);
        }
        if (facts) return finish(facts,false,true);
      }
      const details = await readNoticeDetails(campus,input,signal);
      if (details) return finish(details);
      if (!compound) {
        const facts = await readEventFacts(campus,input,signal);
        if (facts) return finish(facts,false,true);
      }
      const brief = await readApplicationBrief(campus, input, signal);
      if (brief) return finish(brief);
      const deadline = await readExplicitExtendedDeadline(campus, input, signal);
      if (deadline) return finish(deadline);
      const revised = await readExplicitRevisedNotice(campus, input, signal);
      if (revised) return finish(revised);
      const workStudy = await readWorkStudyApplication(campus, input, signal);
      if (workStudy) return finish(workStudy);
      const schedule = await readExplicitSchoolSchedule(campus, input, signal);
      if (schedule) return finish(schedule);
      const latest = await readLatestScopedNotices(campus, input, signal);
      if (latest) return finish(latest);
      if (!isNoticeRequest(input)) {
        const info = await runCampusInfo(guides, providers, input.text, signal, undefined, campus, run);
        if (stats.completion?.state === "verified") {
          signal.throwIfAborted();
          timings.school = Date.now() - started;
          return save(finalizePublic(info), false, turn);
        }
        return finish(info);
      }
      const result = await runNotice(reader, providers, input, signal, undefined, {
        search: (query, abort, _scope, options) => campus.search(query, abort, input.kind === "text" ? input.text : query, options),
        direct: async (url, abort) => {
          const notice = await campus.direct(url, abort);
          return notice === undefined ? await guides.direct(url, abort) ?? undefined : notice;
        },
      }, connection().tavily, run).catch(error => {
        signal.throwIfAborted();
        if (!(error instanceof ModelUnavailableError) || input.kind !== "text" || input.verify || input.attachment) throw error;
        return runCampusInfo(guides, { async ask() { throw error; } }, input.text, signal, undefined, campus, run);
      });
      return finish(result, input.kind === "kakao" || Boolean(input.attachment));
    })));
    handle("sample", mode => research(async signal => save(await (mode === "campus" ? sampleCampusInfo(signal) : sampleNotice(signal)))));
    handle("cancel", () => { active?.abort(); return null; });
    handle("pdf", async (raw, pageValue) => {
      const url = safeWebUrl(z.string().max(2048).parse(raw));
      const page = z.number().int().positive().parse(pageValue);
      if (!url || !allowedDocumentLinks.get(url)?.has(page)) throw new AppError("조사에서 확인한 PDF만 열 수 있어요.");
      try {
        const data = await publicPdf(url, AbortSignal.timeout(15_000));
        if (data) return data;
      } catch { /* Keep the official post accessible when the PDF is unavailable. */ }
      throw new AppError("첨부 PDF를 다시 읽을 수 없어요. 공식 게시글에서 파일을 확인해 주세요.");
    });
    handle("open", async (raw, pageValue) => {
      const url = safeWebUrl(z.string().max(2048).parse(raw));
      const page = z.number().int().positive().optional().parse(pageValue);
      const menu = url && !page && officialCampusUrl(url) && await guideIndex.hasLink(url);
      if (!url || (!allowedDocumentLinks.has(url) && !menu) || (page && !allowedDocumentLinks.get(url)?.has(page))) throw new AppError("조사에서 확인한 주소만 열 수 있어요.");
      return page ? `${url}#page=${page}` : url;
    });
  }

  registerActions();
  return {
    names: [...handlers.keys()],
    cancel: () => active?.abort(),
    async invoke(action: string, input: unknown[]): Promise<Outcome<unknown>> {
      const callback = handlers.get(action);
      if (!callback) return { ok: false, message: "이 기능을 찾을 수 없어요." };
      try { return { ok: true, value: await callback(...input) }; }
      catch (error) {
        if (error instanceof AppError) return { ok: false, message: error.message };
        if (error instanceof z.ZodError) return { ok: false, message: "입력값과 파일 크기를 확인해 주세요." };
        if (error instanceof Error && error.name === "AbortError") return { ok: false, message: "조사를 중단했어요." };
        console.warn("ContextLens request failed", action, error instanceof Error ? error.name : "Error");
        return { ok: false, message: "요청을 완료하지 못했어요. 잠시 후 다시 시도해 주세요." };
      }
    },
  };
}
