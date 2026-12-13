import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { createActions } from "./actions.ts";
import { serveAsset } from "./assets.ts";
import { createStore } from "./store.ts";
import { windowsSecrets } from "./windows-secrets.ts";
import { replyToAction, sendJson } from "./http-api.ts";

const port = Number(process.env.CONTEXTLENS_LOCAL_PORT ?? "48721");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid ContextLens local port.");
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const userData = process.env.CONTEXTLENS_LOCAL_PROFILE || join(process.env.APPDATA ?? process.cwd(), "ContextLens Edge");
const sessionToken = randomBytes(32).toString("base64url");
const cookieName = "contextlens-local";
const assetEntry = "/index.html";
const health = { application: "ContextLens local" };
const store = createStore(userData, windowsSecrets);
const actions = createActions(store, userData);

function authorized(request: IncomingMessage) {
  if (request.headers.origin !== origin) return false;
  const cookie = request.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`));
  const token = cookie?.slice(cookieName.length + 1) ?? "";
  const value = Buffer.from(token);
  const expected = Buffer.from(sessionToken);
  return value.length === expected.length && timingSafeEqual(value, expected);
}

async function respond(request: IncomingMessage, response: ServerResponse) {
  if (request.headers.host !== host) { response.writeHead(403).end(); return; }
  const url = new URL(request.url ?? "/", origin);
  if (request.method === "GET" && url.pathname === "/healthz") { sendJson(response, 200, health); return; }
  if (request.method === "GET" && !url.pathname.startsWith("/api/")) {
    const asset = await serveAsset(url.pathname);
    const headers = Object.fromEntries(asset.headers.entries());
    if (asset.ok && ["/", assetEntry].includes(url.pathname)) {
      headers["Set-Cookie"] = `${cookieName}=${sessionToken}; Path=/; HttpOnly; SameSite=Strict`;
      headers["Cache-Control"] = "no-store";
    }
    response.writeHead(asset.status, headers);
    response.end(Buffer.from(await asset.arrayBuffer()));
    return;
  }
  if (request.method !== "POST" || !url.pathname.startsWith("/api/") || !authorized(request)) { response.writeHead(403).end(); return; }
  await replyToAction(request, response, url.pathname.slice(5), actions.invoke);
}

function launchWindow() {
  const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .filter((path): path is string => Boolean(path))
    .map(path => join(path, "Microsoft", "Edge", "Application", "msedge.exe")).find(existsSync);
  if (!edge) throw new Error("Microsoft Edge was not found.");
  const window = spawn(edge, [`--app=${origin}/`], { detached: true, stdio: "ignore", windowsHide: true });
  window.on("error", () => console.error("Microsoft Edge could not open ContextLens."));
  window.unref();
}

const openWindow = process.argv.includes("--open");
await store.readStore();
const server = createServer((request, response) => {
  void respond(request, response).catch(() => {
    if (!response.headersSent) sendJson(response, 500, { ok: false, message: "앱 요청을 처리하지 못했어요." });
    else response.destroy();
  });
});

server.on("error", async (error: NodeJS.ErrnoException) => {
  try {
    if (error.code !== "EADDRINUSE") throw error;
    const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(2000), redirect: "error" });
    const running = await response.json();
    if (!response.ok || running.application !== health.application) throw error;
    if (openWindow) launchWindow();
  } catch { console.error("ContextLens could not start its local app."); process.exitCode = 1; }
});
server.listen(port, "127.0.0.1", () => {
  console.log(`ContextLens ${origin}`);
  if (openWindow) launchWindow();
});
