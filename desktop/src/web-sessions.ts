import { randomBytes } from "node:crypto";
import { createActions } from "./actions.ts";
import type { HistoryItem } from "./contracts.ts";
import { AppError, ModelUnavailableError } from "./providers.ts";
import type { ContextStore } from "./store.ts";

export const webSessionCookie = "contextlens-web";
const lifetime = 30 * 60_000;
const questionWindow = 10 * 60_000;
const sessionLimit = 32;
const questionLimit = 16;
const parallelLimit = 3;
type Credentials = Awaited<ReturnType<ContextStore["credentials"]>>;
type Session = {
  lastSeen: number; questions: number[]; researching: boolean; actions: ReturnType<typeof createActions>;
};

function createSessionActions(credentials: Credentials) {
  let items: HistoryItem[] = [];
  return createActions({
    connection: () => ({ model: credentials.model, gemini: Boolean(credentials.gemini), tavily: Boolean(credentials.tavily) }),
    async credentials() {
      if (!credentials.gemini) throw new ModelUnavailableError("웹 시연판의 AI 연결이 준비되지 않았어요. 공식 일정 질문이나 샘플 답변을 이용할 수 있어요.");
      return credentials;
    },
    async updateSettings() { throw new AppError("AI 연결은 웹 서버에서 관리해요."); },
    history: () => items,
    async addHistory(item) { items = [item, ...items].slice(0, 25); },
    async removeHistory(id) { items = items.filter(item => item.id !== id); },
  });
}

export function createWebSessions(credentials: Credentials, now = Date.now) {
  const sessions = new Map<string, Session>();
  let active = 0;

  function readCookie(cookie: string | undefined) {
    const token = cookie?.split(";").map(part => part.trim())
      .find(part => part.startsWith(webSessionCookie + "="))?.slice(webSessionCookie.length + 1);
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
    const session = sessions.get(token);
    if (!session || (!session.researching && now() - session.lastSeen >= lifetime)) return undefined;
    return { token, session };
  }

  function open(cookie?: string) {
    const current = readCookie(cookie);
    if (current) { current.session.lastSeen = now(); return current.token; }
    for (const [token, session] of sessions) {
      if (!session.researching && now() - session.lastSeen >= lifetime) sessions.delete(token);
    }
    if (sessions.size >= sessionLimit) return undefined;
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, { lastSeen: now(), questions: [], researching: false, actions: createSessionActions(credentials) });
    return token;
  }

  function access(cookie?: string) {
    const current = readCookie(cookie);
    if (!current) return undefined;
    const { session } = current;
    session.lastSeen = now();
    return async (action: string, input: unknown[]) => {
      if (action !== "notice" && action !== "sample") return session.actions.invoke(action, input);
      if (session.researching) return { ok: false as const, message: "진행 중인 조사를 먼저 끝내거나 중단해 주세요." };
      if (active >= parallelLimit) return { ok: false as const, message: "현재 다른 조사를 처리하고 있어요. 잠시 후 다시 시도해 주세요." };
      const time = now();
      session.questions = session.questions.filter(started => time - started < questionWindow);
      if (session.questions.length >= questionLimit) return { ok: false as const, message: "질문 한도에 도달했어요. 잠시 후 다시 시도해 주세요." };
      session.questions.push(time);
      session.researching = true;
      active++;
      try { return await session.actions.invoke(action, input); }
      finally { session.researching = false; session.lastSeen = now(); active--; }
    };
  }

  return { open, access };
}
