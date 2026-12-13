import { load } from "cheerio";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { listNsuBodies, nsuBoards, pageSize } from "./nsu-source.ts";
import type { NsuEntry } from "./nsu-source.ts";
import { searchWords } from "./retrieval.ts";

type Listing = { boardId: number; total: number | null; entries: NsuEntry[]; lastAttemptFailed?: boolean };
type Hint = { modified: string; text: string; image?: boolean; ocr?: string };
type Index = Record<string, Hint>;
const file = "nsu-body-index.json";
const key = (entry: NsuEntry) => entry.boardId + ":" + entry.id;

export function summarizeBody(html: string) {
  const $ = load(html.slice(0, 800_000), { xml: { xmlMode: false } });
  $("script,style,template,noscript,nav,iframe,[hidden],[aria-hidden=true]").remove();
  const images = $("img[src]");
  const alt = images.toArray().map(img => $(img).attr("alt") || "").join(" ");
  $("br,p,td,th,li,div,tr").after(" ");
  return { text: searchWords($.root().text() + " " + alt, 160).slice(0, 900), image: images.length > 0 || undefined };
}

export async function readBodyIndex(directory?: string): Promise<Index> {
  if (!directory) return {};
  try {
    const data = JSON.parse(await readFile(join(directory, file), "utf8"));
    if (data?.version === 1 && data.rows && typeof data.rows === "object") {
      return Object.fromEntries(Object.entries(data.rows as Index).filter(([k, r]) =>
        /^\d+:\d+$/.test(k) && typeof r?.modified === "string" && typeof r.text === "string" &&
        (r.ocr === undefined || (typeof r.ocr === "string" && /^[가-힣 ]{1,600}$/.test(r.ocr)))));
    }
  } catch { /* Optional and rebuildable. */ }
  return {};
}

// Match both the public listing and its modification stamp. Image-only and
// empty posts count as scanned, but never as searchable text.
export async function extendBodyIndex(directory: string, listings: Listing[], signal: AbortSignal,
  limit = 6, fetchPage = listNsuBodies, progress?: (message: string) => void) {
  signal.throwIfAborted();
  const rows = await readBodyIndex(directory);
  const current = new Map(listings.flatMap(l => l.entries.map(e => [key(e), e] as const)));
  const previousCount = Object.keys(rows).length;
  for (const k of Object.keys(rows)) if (current.get(k)?.modified !== rows[k].modified) delete rows[k];
  const queue = nsuBoards.flatMap((board, priority) => {
    const l = listings.find(item => item.boardId === board.id);
    if (!l || l.total === null || l.lastAttemptFailed) return [];
    const pages = new Set<number>();
    for (const e of l.entries) {
      if (rows[key(e)] || !e.modified) continue;
      pages.add(e.pinned || !e.number ? 1 : Math.max(1, 1 + Math.floor((l.total - e.number) / pageSize)));
    }
    return [...pages].map(page => ({ board, priority, page }));
  }).sort((a,b) => a.page - b.page || a.priority - b.priority);
  const jobs = queue.slice(0, limit);
  let failed = 0, processed = 0;
  const path = join(directory, file);
  await mkdir(directory, { recursive: true });
  async function checkpoint() {
    const tmp = path + "." + process.pid + ".tmp";
    await writeFile(tmp, JSON.stringify({ version: 1, rows }), { mode: 0o600 });
    await rename(tmp, path);
  }
  for (let i = 0; i < jobs.length; i += 2) {
    signal.throwIfAborted();
    if (i && fetchPage === listNsuBodies) await wait(350, undefined, { signal });
    await Promise.all(jobs.slice(i,i+2).map(async ({ board, page }) => {
      try {
        const batch = await fetchPage(board, page, signal);
        for (const { entry, html } of batch) {
          const k = key(entry);
          const original = current.get(k);
          if (entry.boardId !== board.id || rows[k] || !original || original.modified !== entry.modified ||
            original.title !== entry.title) continue;
          rows[k] = { modified: entry.modified, ...summarizeBody(html) };
        }
      } catch { signal.throwIfAborted(); failed++; }
      processed++;
    }));
    if (processed % 10 === 0 || processed === jobs.length) {
      await checkpoint();
      progress?.(processed + "/" + jobs.length + " pages, " + Object.keys(rows).length + " scanned, " + failed + " failed");
    }
  }
  if (!jobs.length && Object.keys(rows).length !== previousCount) await checkpoint();
  return { rows, processed, failed, pendingPages: queue.length - processed + failed };
}
