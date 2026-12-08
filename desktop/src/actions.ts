import { randomUUID } from "node:crypto";
import { z } from "zod";
import { safeWebUrl } from "../../lib/verification.ts";
import { noticeInputSchema, settingsSchema } from "./contracts.ts";
import type { Evidence, HistoryItem, Outcome } from "./contracts.ts";
import { readExplicitExtendedDeadline, readExplicitSchoolSchedule, runNotice } from "./agent.ts";
import { publicPdf, reader } from "./documents.ts";
import { sampleCampusInfo, sampleNotice } from "./fixtures.ts";
import { AppError, createProviders } from "./providers.ts";
import type { Providers } from "./providers.ts";
import type { ContextStore } from "./store.ts";
import { createCampusCatalog } from "./campus-catalog.ts";
import { isNoticeRequest, privateGradeAnswer, readLatestScopedNotices, runCampusInfo } from "./campus-info.ts";
import { createCampusInfoSources, officialCampusUrl } from "./campus-info-sources.ts";
import { readableCampusHistory } from "./campus-info-history.ts";

type Handler = (...input: unknown[]) => Promise<unknown> | unknown;

export function createActions(store: ContextStore, directory: string, providersFor = createProviders) {
  const { addHistory, connection, credentials, history, removeHistory, updateSettings } = store;
  const campus = createCampusCatalog(directory, reader);
  const guides = createCampusInfoSources(reader, undefined, directory);
  const handlers = new Map<string, Handler>();
  const allowedDocumentLinks = new Map<string, Set<number>>();
  let active: AbortController | null = null;

  function handle(action: string, callback: Handler) { handlers.set(action, callback); }

  function linksOf(result: HistoryItem["result"]) {
    const proof = (item: Evidence) => [{ url: item.url, page: item.page }, { url: item.publisherUrl }];
    if (result.kind === "campus-info") return [...result.sources, ...result.sections.flatMap(section => section.evidence.flatMap(proof)),
      ...(result.guidePages ?? []).map(entry => ({ url: entry.url, page: entry.pdf ? entry.page : undefined }))];
    return [
      ...result.items.flatMap(item => item.evidence.flatMap(proof)), ...result.conditions.flatMap(condition => proof(condition.evidence)), { url: result.applyUrl },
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new AppError("조사 시간이 길어졌어요. 조건을 좁혀 다시 시도해 주세요.")), 130_000);
    active = controller;
    try { return await run(controller.signal); }
    finally { clearTimeout(timer); active = null; }
  }

  async function save(result: HistoryItem["result"], privateInput = false): Promise<HistoryItem> {
    const id = randomUUID();
    allowLinks(result);
    const persisted = privateInput && result.kind === "notice" ? {
      ...result,
      title: "사용자 제공 공지 조사",
      items: result.items.map(item => ({ ...item, claim: "", reason: "", evidence: item.evidence.filter(proof => proof.kind !== "user") })),
      notes: ["기록에는 공식 조사 결과만 저장했어요."],
    } : result;
    await addHistory({ id, result: persisted });
    return { id, result };
  }

  function registerActions() {
    handle("settings", connection);
    handle("save-settings", input => updateSettings(settingsSchema.parse(input)));
    handle("history", () => {
      const items = history().map(item => item.result.kind === "campus-info" ? { ...item, result: readableCampusHistory(item.result) } : item);
      for (const { result } of items) allowLinks(result);
      return items;
    });
    handle("remove", async id => { await removeHistory(z.string().uuid().parse(id)); return null; });
    handle("campus-status", () => campus.status());
    handle("refresh-campus", () => research(signal => campus.refresh(signal)));
    handle("guide-coverage", raw => {
      const task = z.enum(["scan", "read"]).optional().parse(raw);
      return task ? research(signal => guides.updateCoverage(task, signal)) : guides.coverageStatus();
    });
    handle("notice", raw => research(async signal => {
      const input = noticeInputSchema.parse(raw);
      const privateGrade = privateGradeAnswer(input);
      if (privateGrade) return save(privateGrade);
      const deadline = await readExplicitExtendedDeadline(campus, input, signal);
      if (deadline) return save(deadline);
      const schedule = await readExplicitSchoolSchedule(campus, input, signal);
      if (schedule) return save(schedule);
      const latest = await readLatestScopedNotices(campus, input, signal);
      if (latest) return save(latest);
      let configured: Promise<Providers> | undefined;
      const connected = () => configured ??= credentials().then(providersFor);
      const providers: Providers = {
        async ask(...args) {
          const provider = await connected();
          return provider.ask(...args);
        },
        async search(...args) {
          const provider = await connected();
          return provider.search(...args);
        },
      };
      if (!isNoticeRequest(input)) return save(await runCampusInfo(guides, providers, input.text, signal, undefined, campus));
      return save(await runNotice(reader, providers, input, signal, undefined, {
        search: (query, abort) => campus.search(query, abort, input.kind === "text" ? input.text : query),
        direct: async (url, abort) => {
          const notice = await campus.direct(url, abort);
          return notice === undefined ? await guides.direct(url, abort) ?? undefined : notice;
        },
      }, connection().tavily), input.kind === "kakao" || Boolean(input.attachment));
    }));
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
      const menu = url && !page && officialCampusUrl(url) && await guides.hasLink(url);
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
