import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { serveAsset } from "./assets.ts";
import { replyToAction, sendJson } from "./http-api.ts";
import { DEFAULT_MODEL } from "./providers.ts";
import { createWebSessions, webSessionCookie } from "./web-sessions.ts";

const port = Number(process.env.CONTEXTLENS_WEB_PORT ?? "48722");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid web demo port.");
const bind = "127.0.0.1";
const host = bind + ":" + port;
const origin = "http://" + host;
const sessions = createWebSessions({
  model: process.env.CONTEXTLENS_WEB_MODEL?.trim() || DEFAULT_MODEL,
  gemini: process.env.CONTEXTLENS_WEB_GEMINI_KEY?.trim() || "",
  tavily: process.env.CONTEXTLENS_WEB_TAVILY_KEY?.trim() || "",
});
const actions = new Set(["progress", "history", "remove", "notice", "sample", "cancel", "pdf", "open"]);

async function respond(request: IncomingMessage, response: ServerResponse) {
  if (request.headers.host !== host) { response.writeHead(403).end(); return; }
  const url = new URL(request.url ?? "/", origin);
  if (url.origin !== origin) { response.writeHead(403).end(); return; }
  if (request.method === "GET" && url.pathname === "/healthz") {
    sendJson(response, 200, { application: "New Neo web demo" });
    return;
  }
  if (request.method === "GET" && !url.pathname.startsWith("/api/")) {
    const asset = await serveAsset(url.pathname, true);
    const headers = Object.fromEntries(asset.headers.entries());
    if (asset.ok && (url.pathname === "/" || url.pathname === "/index.html")) {
      const token = sessions.open(request.headers.cookie);
      if (!token) { sendJson(response, 503, { ok: false, message: "지금 시연판이 사용 중이에요. 잠시 후 다시 열어 주세요." }); return; }
      headers["Set-Cookie"] = webSessionCookie + "=" + token + "; Path=/; HttpOnly; SameSite=Strict";
      headers["Cache-Control"] = "no-store";
    }
    response.writeHead(asset.status, headers).end(Buffer.from(await asset.arrayBuffer()));
    return;
  }
  if (request.method !== "POST" || !url.pathname.startsWith("/api/") || request.headers.origin !== origin) {
    sendJson(response, 403, { ok: false, message: "웹 시연판에서 다시 시도해 주세요." });
    return;
  }
  const action = url.pathname.slice(5);
  if (!actions.has(action)) { sendJson(response, 404, { ok: false, message: "이 기능을 찾을 수 없어요." }); return; }
  const invoke = sessions.access(request.headers.cookie);
  if (!invoke) {
    sendJson(response, 401, { ok: false, message: "브라우저 세션이 끝났어요. 페이지를 새로고침해 주세요." });
    return;
  }
  await replyToAction(request, response, action, invoke);
}

const server = createServer((request, response) => {
  void respond(request, response).catch(() => {
    if (!response.headersSent) sendJson(response, 500, { ok: false, message: "웹 요청을 처리하지 못했어요." });
    else response.destroy();
  });
});
server.listen(port, bind, () => console.log("New Neo web demo " + origin));
