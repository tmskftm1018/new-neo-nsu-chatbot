import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./renderer/", import.meta.url));
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".wasm": "application/wasm", ".png": "image/png",
};

const csp = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'";

export async function serveAsset(pathname: string, web = false) {
  try {
    const file = resolve(root, `.${decodeURIComponent(pathname === "/" ? "/index.html" : pathname)}`);
    const offset = relative(root, file);
    if (isAbsolute(offset) || offset.startsWith(`..${sep}`) || offset === ".." || offset.includes(":")) return new Response(null, { status: 403 });
    const bytes = await readFile(file);
    const body = web && (pathname === "/" || pathname === "/index.html")
      ? bytes.toString("utf8").replace('<html lang="ko">', '<html lang="ko" data-app-mode="web">') : new Uint8Array(bytes);
    return new Response(body, { headers: {
      "Content-Type": mime[extname(file)] ?? "application/octet-stream",
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    } });
  } catch { return new Response(null, { status: 404 }); }
}
