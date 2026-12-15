import { load } from "cheerio";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { listNsuBodies, nsuBoards, pageSize } from "./nsu-source.ts";
import type { NsuEntry } from "./nsu-source.ts";
import { htmlBoards, readHtmlNotice } from "./campus-html-boards.ts";
import { publicHtml } from "./documents.ts";
import { searchWords } from "./retrieval.ts";

type Listing = { boardId: number; total: number | null; entries: NsuEntry[]; lastAttemptFailed?: boolean };
type Hint = { modified: string; text: string; image?: boolean; ocr?: string; title?:string; checkedAt?:string };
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
        /^-?\d+:\d+$/.test(k) && typeof r?.modified === "string" && typeof r.text === "string" &&
        (!k.startsWith("-")||typeof r.title==="string"&&r.title.length<=240&&typeof r.checkedAt==="string") &&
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

const htmlHintTtl=30*86400000;
const maxHtmlRows=1400;
export function matchesBodyHint(entry:NsuEntry,hint:Hint|undefined,now=Date.now()){
  if(!hint||hint.modified!==entry.modified)return false;
  const age=now-Date.parse(hint.checkedAt??"");
  return entry.boardId>0||hint.title===entry.title&&age>=0&&age<htmlHintTtl;
}

// Separate manually invoked HTML lane. Candidates come only from the
// existing validated registry. A matching hint is never an answer or quote.
export async function extendHtmlBodyIndex(directory:string,listings:Listing[],signal:AbortSignal,limit=3,getHtml=publicHtml){
  signal.throwIfAborted();
  const rows=await readBodyIndex(directory);
  const now=Date.now();
  const boards=htmlBoards.flatMap(board=>{
    const listing=listings.find(l=>l.boardId===board.id&&!l.lastAttemptFailed&&l.total!==null);
    if(!listing)return [];
    const entries=listing.entries.filter(e=>e.boardId===board.id&&!e.linkedNotice&&
      Number.isSafeInteger(e.id)&&e.id>0&&e.title.length<=240&&Boolean(e.modified&&e.posted)&&Date.parse(e.posted)<=now&&
      !/개인(?:별|정보)|(?:합격자|수험생|재학생|신청자|등록자)\s*(?:명단|목록)|연락망|성적표|예약\s*내역/.test(e.title));
    const seen=entries.filter(e=>matchesBodyHint(e,rows[key(e)],now)).length;
    const pending=entries.filter(e=>!matchesBodyHint(e,rows[key(e)],now)).sort((a,b)=>b.posted.localeCompare(a.posted)||b.id-a.id);
    return [{board,seen,pending}];
  }).sort((a,b)=>a.seen-b.seen);
  const jobs=boards.flatMap(({board,pending})=>pending[0]?[{board,entry:pending[0]}]:[])
    .slice(0,Math.min(3,Math.max(0,limit)));
  let failed=0,processed=0;
  for(const {board,entry} of jobs){
    signal.throwIfAborted();
    try{
      const forbid=async()=>{throw Error("Only registered HTML body text is allowed");};
      const doc=await readHtmlNotice(board,entry.id,{read:forbid,image:forbid,localPdf:forbid},signal,entry,getHtml,true);
      const text=searchWords(doc.bundle.passages.filter(p=>p.kind==="official"&&!p.extraction&&!p.page&&!p.fileName&&
        p.url===doc.bundle.url&&(!p.publisherUrl||p.publisherUrl===doc.bundle.url)).map(p=>p.text).join(" "),160).slice(0,900);
      rows[key(entry)]={modified:entry.modified,title:entry.title,checkedAt:new Date().toISOString(),text};
    }catch{signal.throwIfAborted();failed++;}
    processed++;
  }
  if(processed>failed){
    const html=Object.entries(rows).filter(([key])=>key.startsWith("-"))
      .sort((a,b)=>(b[1].checkedAt??"").localeCompare(a[1].checkedAt??""));
    for(const [key] of html.slice(maxHtmlRows))delete rows[key];
    const path=join(directory,file),tmp=path+"."+process.pid+".html.tmp";
    await mkdir(directory,{recursive:true});
    await writeFile(tmp,JSON.stringify({version:1,rows}),{mode:0o600});
    await rename(tmp,path);
  }
  return {rows,processed,failed};
}
