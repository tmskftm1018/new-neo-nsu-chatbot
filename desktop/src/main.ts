import { app, BrowserWindow, ipcMain, protocol, safeStorage, session, shell } from "electron";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import squirrelStarted from "electron-squirrel-startup";
import { createActions } from "./actions.ts";
import { AppError } from "./providers.ts";
import { serveAsset } from "./assets.ts";
import { createStore } from "./store.ts";
import { appName } from "./app-brand.ts";

const entry = "contextlens://app/index.html";
let window: BrowserWindow | null = null;

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-software-rasterizer");
protocol.registerSchemesAsPrivileged([{ scheme: "contextlens", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

async function start() {
  await app.whenReady();
  const store = createStore(app.getPath("userData"), {
    async protect(value) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new AppError("Windows 암호화 저장소를 사용할 수 없어요.");
      return (await safeStorage.encryptStringAsync(value)).toString("base64");
    },
    async unprotect(value) {
      return (await safeStorage.decryptStringAsync(Buffer.from(value, "base64"))).result;
    },
  });
  await store.readStore();
  const actions = createActions(store, app.getPath("userData"));
  protocol.handle("contextlens", request => {
    const url = new URL(request.url);
    return url.hostname === "app" && request.method === "GET" ? serveAsset(url.pathname) : new Response(null, { status: 403 });
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  for (const action of actions.names) {
    ipcMain.handle(`lens:${action}`, async (event, ...input) => {
      if (!window || event.sender !== window.webContents || event.senderFrame?.url !== entry || event.senderFrame.parent) return { ok: false, message: "앱 화면에서만 실행할 수 있어요." };
      const outcome = await actions.invoke(action, input);
      if (action !== "open" || !outcome.ok || typeof outcome.value !== "string") return outcome;
      try {
        await shell.openExternal(outcome.value);
        return { ok: true, value: null };
      } catch { return { ok: false, message: "공식 링크를 열 수 없어요." }; }
    });
  }
  window = new BrowserWindow({
    width: 1330, height: 860, minWidth: 780, minHeight: 560, title: appName, backgroundColor: "#f3f5f4", autoHideMenuBar: true,
    webPreferences: { preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, webgl: false },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.on("closed", () => { window = null; actions.cancel(); });
  await window.loadURL(entry);
}

if (!squirrelStarted) {
  const profile = app.commandLine.getSwitchValue("user-data-dir");
  if (profile && isAbsolute(profile)) app.setPath("userData", profile);
  if (!app.requestSingleInstanceLock()) app.quit();
  else {
    app.on("second-instance", () => {
      if (window?.isMinimized()) window.restore();
      window?.focus();
    });
    app.on("window-all-closed", () => app.quit());
    void start().catch(error => { console.error("ContextLens startup failed", error); app.exit(1); });
  }
}
