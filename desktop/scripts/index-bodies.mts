import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { extendBodyIndex } from "../src/body-index.ts";
const directory = process.argv[2];
if (!directory) throw new Error("Supply a directory with nsu-notices.json");
const { listings } = JSON.parse(await readFile(join(directory, "nsu-notices.json"), "utf8"));
const { rows, ...summary } = await extendBodyIndex(directory, listings, AbortSignal.timeout(30 * 60000),
  Number(process.argv[3] ?? 250), undefined, console.log);
const all = Object.values(rows);
console.log({ ...summary, scanned: all.length, searchable: all.filter(r => r.text).length,
  images: all.filter(r => r.image).length, onlyImages: all.filter(r => r.image && !r.text).length });
