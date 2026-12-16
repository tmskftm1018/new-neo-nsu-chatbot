import type { DesktopApi, Outcome } from "../contracts.ts";

const unavailable = { ok: false as const, message: "챗봇 실행 서비스에 연결하지 못했어요." };

async function call<T>(action: string, ...input: unknown[]): Promise<Outcome<T>> {
  try {
    const response = await fetch(`/api/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    if (response.headers.get("content-type")?.startsWith("application/json")) return await response.json() as Outcome<T>;
    return unavailable;
  } catch { return unavailable; }
}

function asBase64(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  const chunks: string[] = [];
  for (let offset = 0; offset < view.length; offset += 16_384) chunks.push(String.fromCharCode(...view.subarray(offset, offset + 16_384)));
  return btoa(chunks.join(""));
}

export function attachLocalBridge(web = false) {
  const loopback = location.protocol === "http:" && location.hostname === "127.0.0.1";
  if (window.contextLens || (!loopback && !(web && location.protocol === "https:"))) return;
  const bridge: DesktopApi = {
    progress: () => call("progress"),
    settings: () => call("settings"),
    saveSettings: input => call("save-settings", input),
    notice: input => call("notice", input.attachment ? { ...input, attachment: { ...input.attachment, bytes: asBase64(input.attachment.bytes) } } : input),
    autoNotices: command => call("auto-notices", command),
    campusStatus: () => call("campus-status"),
    refreshCampus: task => task ? call("refresh-campus", task) : call("refresh-campus"),
    guideCoverage: task => task ? call("guide-coverage", task) : call("guide-coverage"),
    sample: mode => mode ? call("sample", mode) : call("sample"),
    cancel: () => call("cancel"),
    history: () => call("history"),
    remove: id => call("remove", id),
    async open(url, page) {
      const tab = window.open("about:blank", "_blank");
      if (!tab) return { ok: false, message: "링크를 열 새 창을 만들 수 없어요." };
      tab.opener = null;
      const outcome = page ? await call<string>("open", url, page) : await call<string>("open", url);
      if (!outcome.ok) { tab.close(); return outcome; }
      tab.location.replace(outcome.value);
      return { ok: true, value: null };
    },
    async pdf(url, page) {
      try {
        const response = await fetch("/api/pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify([url, page]) });
        const type = response.headers.get("content-type") ?? "";
        if (type === "application/octet-stream" && response.ok) return { ok: true, value: new Uint8Array(await response.arrayBuffer()) };
        if (type.startsWith("application/json")) return await response.json() as Outcome<Uint8Array>;
        return unavailable;
      } catch { return unavailable; }
    },
  };
  window.contextLens = bridge;
}
