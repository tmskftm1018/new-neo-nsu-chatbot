import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_MODEL, ModelUnavailableError } from "./providers.ts";
import type { HistoryItem, SettingsInput } from "./contracts.ts";

type Settings = { model: string; gemini?: string; tavily?: string };
type State = { settings: Settings; history: unknown[] };

function emptyState(): State { return { settings: { model: DEFAULT_MODEL }, history: [] }; }

function isCampusHistory(value: unknown): value is HistoryItem {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !("result" in value)) return false;
  const result = value.result;
  return Boolean(result && typeof result === "object" && "kind" in result && (result.kind === "notice" || result.kind === "campus-info"));
}

export type SecretStore = { protect(value: string): Promise<string>; unprotect(value: string): Promise<string> };

export function createStore(directory: string, secrets: SecretStore) {
  const filePath = join(directory, "contextlens.json");
  let state = emptyState();
  let queued: Promise<void> = Promise.resolve();

  async function readStore() {
    try {
      const stored: Partial<State> = JSON.parse(await readFile(filePath, "utf8"));
      state = {
        ...stored,
        settings: { ...emptyState().settings, ...stored.settings },
        history: Array.isArray(stored.history) ? stored.history : [],
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("ContextLens could not read local settings.");
    }
  }

  function mutate(update: (current: State) => State) {
    const operation = queued.then(async () => {
      const next = update(state);
      const file = filePath;
      await mkdir(directory, { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
      await rename(`${file}.tmp`, file);
      state = next;
    });
    queued = operation.catch(() => undefined);
    return operation;
  }

  function connection() { return { gemini: Boolean(state.settings.gemini), tavily: Boolean(state.settings.tavily), model: state.settings.model }; }

  async function updateSettings(input: SettingsInput) {
    const { model, gemini, tavily } = input;
    const encrypted: Partial<Settings> = {};
    if (model) encrypted.model = model;
    if (gemini !== undefined) encrypted.gemini = gemini ? await secrets.protect(gemini) : undefined;
    if (tavily !== undefined) encrypted.tavily = tavily ? await secrets.protect(tavily) : undefined;
    await mutate(current => ({ ...current, settings: { ...current.settings, ...encrypted } }));
    return connection();
  }

  async function credentials(includeSearch = true) {
    const { gemini, tavily, model } = state.settings;
    if (!gemini) throw new ModelUnavailableError("설정에서 Gemini API 키를 연결해 주세요.");
    try {
      return { model, gemini: await secrets.unprotect(gemini), tavily: includeSearch && tavily ? await secrets.unprotect(tavily) : "" };
    } catch { throw new ModelUnavailableError("저장한 API 키를 읽을 수 없어요. 설정에서 키를 다시 입력해 주세요."); }
  }

  function history() { return state.history.filter(isCampusHistory); }

  function addHistory(item: HistoryItem) {
    return mutate(current => {
      const visible = [item, ...current.history.filter(isCampusHistory)].slice(0, 25);
      // Keep records from older releases out of the visible history and its limit.
      const archived = current.history.filter(row => !isCampusHistory(row));
      return { ...current, history: [...visible, ...archived] };
    });
  }

  function removeHistory(id: string) {
    return mutate(current => ({ ...current, history: current.history.filter(item => !isCampusHistory(item) || item.id !== id) }));
  }

  return { readStore, connection, updateSettings, credentials, history, addHistory, removeHistory };
}

export type ContextStore = ReturnType<typeof createStore>;
