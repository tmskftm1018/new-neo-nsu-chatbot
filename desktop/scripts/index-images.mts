// Offline preparation for a public board snapshot. Never load user settings,
// send anything to an LLM, or download PDF/Hangul attachments for this pass.
import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { readBodyIndex } from "../src/body-index.ts";
import { reader } from "../src/documents.ts";
import { readNsuNotice, nsuBoards } from "../src/nsu-source.ts";
import type { NsuEntry } from "../src/nsu-source.ts";
import { imageKeys } from "../src/retrieval.ts";
const dir = process.argv[2];
const since = process.argv[3];
if (!dir || !/^20\d\d-\d\d-\d\d$/.test(since)) throw Error("Supply a snapshot directory and start date YYYY-MM-DD");
const path = join(dir, "nsu-body-index.json");
const rows = await readBodyIndex(dir);
const {listings}: {listings: {entries: NsuEntry[]}[]} = JSON.parse(await readFile(join(dir,"nsu-notices.json"), "utf8"));
const imageReader = { ...reader, read: async () => null };
const signal = AbortSignal.timeout(10*60_000);
const queue = listings.flatMap(l=>l.entries).filter(e => {
  const hint = rows[e.boardId + ":" + e.id];
  return e.posted >= since && hint?.modified === e.modified && hint.image && !hint.text && !hint.ocr;
}).sort((a,b)=>b.posted.localeCompare(a.posted)).slice(0, 40);
let read = 0, scanned = 0;
for (const entry of queue) {
  await wait(300, undefined, {signal});
  const board = nsuBoards.find(b => b.id === entry.boardId)!;
  const doc = await readNsuNotice(board, entry.id, imageReader, signal, entry).catch(()=>null);
  signal.throwIfAborted();
  const keys = doc?.entry.modified === entry.modified && doc.entry.title === entry.title && imageKeys(doc.bundle.passages);
  if (keys) {
    rows[entry.boardId + ":" + entry.id].ocr = keys;
    read++;
  }
  scanned++;
  if (scanned % 5 === 0 || scanned === queue.length) {
    const temp = path + "." + process.pid + ".tmp";
    await writeFile(temp, JSON.stringify({version:1,rows}), {mode:0o600});
    await rename(temp,path);
    console.log({scanned, read, total: queue.length});
  }
}
