import { join } from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";
import { openModel } from "../src/e5-model.ts";
import { version, indexName, pack, menuText, titleText, vectorKey } from "../src/vector-format.ts";

const directory = process.argv[2];
if (!directory) throw Error("Specify an isolated directory containing the public board and menu snapshots");
const read = async (file: string) => JSON.parse(await readFile(join(directory, file), "utf8"));
const { listings } = await read("nsu-notices.json");
const menus = await read("nsu-guide-coverage.json");
const titles = [
  ...new Set<string>(
    [
      ...menus.flatMap((s) =>
        s.entries.filter((e) => !e.target.dynamic).flatMap((e) => [e.target.title, menuText(e.target, e.keys)]),
      ),
      ...listings
        .flatMap((l) => l.entries)
        .sort((a, b) => b.posted.localeCompare(a.posted))
        .map((e) => e.title),
    ].map(titleText),
  ),
].filter(Boolean);
const cache = await read(indexName).catch(() => null);
const rows: Record<string, string> = {};
const pending = titles
  .filter((t) => {
    const k = vectorKey(t);
    if (cache?.version === version && cache.rows[k]) rows[k] = cache.rows[k];
    return !rows[k];
  })
  .slice(0, Number(process.argv[3] ?? titles.length));
const encode = await openModel();
const start = Date.now();
console.log("Unique titles", titles.length, "pending", pending.length);
const file = join(directory, indexName);
for (let i = 0; i < pending.length; i += 16) {
  const batch = pending.slice(i, i + 16);
  const vectors = await encode(batch);
  batch.forEach((t, j) => (rows[vectorKey(t)] = pack(vectors[j])));
  if (i === 0 || (i + 16) % 256 === 0 || i + 16 >= pending.length) {
    await writeFile(file + ".tmp", JSON.stringify({ version, rows }), { mode: 0o600 });
    await rename(file + ".tmp", file);
    console.log(Object.keys(rows).length, Math.round((Date.now() - start) / 100) / 10, "s");
  }
}
