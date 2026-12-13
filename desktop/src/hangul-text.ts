import { inflateRawSync } from "node:zlib";
import { read as readCompoundFile } from "cfb";
import { load } from "cheerio";
import { fromBufferPromise } from "yauzl";

export type HangulIssue = "not-hangul" | "protected" | "limit" | "unavailable";
export type HangulBlock = { text: string; locator: string };
export type HangulText = { blocks: HangulBlock[]; issue?: HangulIssue };

const maxExpanded = 24 * 1024 * 1024;
const maxSections = 100;
const hwpMagic = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const extendedControls = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23]);

function hwpParagraph(data: Buffer) {
  if (data.length % 2) throw new Error("Invalid HWP paragraph");
  const text = data.toString("utf16le");
  let result = "";
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    if (code >= 32) result += text[at];
    else if (extendedControls.has(code)) {
      if (text.charCodeAt(at + 7) !== code) throw new Error("Invalid HWP paragraph control");
      if (code === 9) result += " ";
      at += 7;
    } else if (code === 10 || code === 24 || code === 30 || code === 31) {
      result += code === 24 ? "-" : " ";
    }
  }
  return result.replace(/\s+/g, " ").trim();
}

function* hwpRecords(section: Buffer) {
  for (let offset = 0; offset < section.length;) {
    const header = section.readUInt32LE(offset);
    offset += 4;
    let size = header >>> 20;
    if (size === 0xfff) { size = section.readUInt32LE(offset); offset += 4; }
    if (offset + size > section.length) throw new Error("Truncated HWP record");
    const data = section.subarray(offset, offset + size);
    offset += size;
    yield { tag: header & 0x3ff, level: (header >>> 10) & 0x3ff, data };
  }
}

type Cell = { row: number; column: number; paragraphs: string[] };
type Table = { level: number; number: number; height: number; width: number; cells: Cell[]; cell?: Cell };

function hwpBlocks(section: Buffer, number: number) {
  const blocks: HangulBlock[] = [];
  const sectionLabel = (number + 1) + "구역";
  const tables: Table[] = [];
  let tableNumber = 0;
  let paragraph = 0;
  let hiddenLevel: number | undefined;
  const finishTable = (table: Table) => {
    const rows = new Map<number, Cell[]>();
    for (const cell of table.cells) {
      const cells = rows.get(cell.row) ?? [];
      cells.push(cell);
      rows.set(cell.row, cells);
    }
    for (const [row, cells] of [...rows].sort(([a], [b]) => a - b)) {
      const text = cells.sort((a, b) => a.column - b.column).map(cell => cell.paragraphs.join(" ")).filter(Boolean).join(" ");
      if (text) blocks.push({ text, locator: sectionLabel + " · 표 " + table.number + " · " + (row + 1) + "행" });
    }
  };
  for (const { tag, level, data } of hwpRecords(section)) {
    while (tables.length && tables.at(-1)!.level >= level) finishTable(tables.pop()!);
    if (hiddenLevel !== undefined && level <= hiddenLevel) hiddenLevel = undefined;
    if (hiddenLevel !== undefined) continue;
    const control = tag === 71 ? data.subarray(0, 4).toString("ascii") : "";
    if (control === "daeh" || control === "toof" || control === "  nf" || control === "  ne") {
      hiddenLevel = level;
      continue;
    }
    if (control === " lbt") {
      tables.push({ level, number: ++tableNumber, height: 0, width: 0, cells: [] });
      continue;
    }
    const table = tables.at(-1);
    if (table && level === table.level + 1) {
      if (tag === 77 && data.length >= 8) {
        table.height = data.readUInt16LE(4);
        table.width = data.readUInt16LE(6);
      }
      if (tag === 72) {
        table.cell = undefined;
        if (data.length >= 32) {
          // The classic 32-byte cell uses a six-byte list header. Extended cells use eight bytes.
          const address = data.length === 32 ? 6 : 8;
          const column = data.readUInt16LE(address);
          const row = data.readUInt16LE(address + 2);
          const columns = data.readUInt16LE(address + 4);
          const rows = data.readUInt16LE(address + 6);
          if (columns && rows && row + rows <= table.height && column + columns <= table.width) {
            table.cell = { row, column, paragraphs: [] };
            table.cells.push(table.cell);
          }
        }
      }
    }
    if (tag !== 67) continue;
    const text = hwpParagraph(data);
    if (!text) continue;
    if (table?.cell) table.cell.paragraphs.push(text);
    else blocks.push({ text, locator: table ? sectionLabel + " · 표 " + table.number : sectionLabel + " · 문단 " + ++paragraph });
  }
  while (tables.length) finishTable(tables.pop()!);
  return blocks;
}

function unpackHwp(bytes: Buffer): HangulText {
  const file = readCompoundFile(bytes, { type: "buffer" });
  const paths = file.FullPaths.map(path => path.slice(path.indexOf("/") + 1));
  const get = (index: number) => Buffer.from(file.FileIndex[index]?.content ?? []);
  const header = get(paths.indexOf("FileHeader"));
  if (header.length < 40 || header.subarray(0, 17).toString("ascii") !== "HWP Document File") {
    return { blocks: [], issue: "not-hangul" };
  }
  const flags = header.readUInt32LE(36);
  if (flags & 0x516) return { blocks: [], issue: "protected" };
  const sections = paths.flatMap((path, index) => {
    const section = /^BodyText\/Section(\d+)$/.exec(path)?.[1];
    return section === undefined ? [] : [{ number: Number(section), index }];
  }).sort((a, b) => a.number - b.number);
  const blocks: HangulBlock[] = [];
  let remaining = maxExpanded;
  for (const { number, index } of sections.slice(0, maxSections)) {
    if (remaining <= 0) return { blocks, issue: "limit" };
    const stream = get(index);
    let section;
    try { section = flags & 1 ? inflateRawSync(stream, { maxOutputLength: remaining }) : stream; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") return { blocks, issue: "limit" };
      throw error;
    }
    remaining -= section.length;
    if (remaining < 0) return { blocks, issue: "limit" };
    blocks.push(...hwpBlocks(section, number));
  }
  return { blocks, issue: sections.length > maxSections ? "limit" : undefined };
}

const xmlName = (node: object) => "name" in node && typeof node.name === "string" ? node.name.split(":").at(-1) : undefined;

function hwpxBlocks(xml: string, number: number) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("Unsupported HWPX XML");
  const $ = load(xml, { xml: true });
  if (!$.root().children().toArray().some(el => xmlName(el) === "sec")) throw new Error("Invalid HWPX section");
  const section = (number + 1) + "구역";
  const tables = new Map($("*").filter((_, el) => xmlName(el) === "tbl").toArray().map((el, i) => [el, i + 1]));
  const rows = new Map<string, HangulBlock>();
  const blocks: HangulBlock[] = [];
  let paragraph = 0;
  $("*").filter((_, el) => xmlName(el) === "p").each((_, element) => {
    const node = $(element);
    const ancestors = node.parents().toArray();
    if (ancestors.some(el => ["header", "footer", "footNote", "endNote"].includes(xmlName(el) ?? ""))) return;
    const text = node.children().filter((_, el) => xmlName(el) === "run")
      .children().filter((_, el) => xmlName(el) === "t").toArray()
      .map(el => $(el).children().is("*") ? $(el).clone().children().before(" ").end().text() : $(el).text())
      .join("").replace(/\s+/g, " ").trim();
    if (!text) return;
    const tr = ancestors.find(el => xmlName(el) === "tr");
    const table = ancestors.find(el => xmlName(el) === "tbl");
    if (!tr || !table) {
      blocks.push({ text, locator: section + " · 문단 " + ++paragraph });
      return;
    }
    const row = $(tr).prevAll().filter((_, el) => xmlName(el) === "tr").length + 1;
    const locator = section + " · 표 " + tables.get(table) + " · " + row + "행";
    const existing = rows.get(locator);
    if (existing) existing.text += " " + text;
    else {
      const block = { locator, text };
      rows.set(locator, block);
      blocks.push(block);
    }
  });
  return blocks;
}

async function unpackHwpx(bytes: Buffer): Promise<HangulText> {
  const zip = await fromBufferPromise(bytes, { lazyEntries: true, autoClose: false, strictFileNames: true });
  try {
    if (zip.entryCount > 4000) return { blocks: [], issue: "limit" };
    const sections = new Map<number, string>();
    let verifiedMime = false;
    let limited = false;
    let remaining = maxExpanded;
    for await (const entry of zip.eachEntry()) {
      const mime = entry.fileName === "mimetype";
      const section = /^Contents\/section(\d+)\.xml$/.exec(entry.fileName)?.[1];
      if (!mime && section === undefined) continue;
      if (entry.isEncrypted()) return { blocks: [], issue: "protected" };
      if ((mime && entry.uncompressedSize > 128) || entry.uncompressedSize > remaining ||
        (!mime && sections.size >= maxSections)) {
        limited = true;
        continue;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      const value = Buffer.concat(chunks).toString("utf8");
      if (mime) verifiedMime = value.trim() === "application/hwp+zip";
      else sections.set(Number(section), value);
      remaining -= entry.uncompressedSize;
    }
    if (!verifiedMime) return { blocks: [], issue: "not-hangul" };
    const blocks = [...sections].sort(([a], [b]) => a - b).flatMap(([number, xml]) => hwpxBlocks(xml, number));
    return { blocks, issue: limited ? "limit" : undefined };
  } finally { zip.close(); }
}

export async function readHangulText(bytes: Buffer): Promise<HangulText> {
  try {
    const result = bytes.subarray(0, 8).equals(hwpMagic) ? unpackHwp(bytes)
      : bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) ? await unpackHwpx(bytes)
      : { blocks: [], issue: "not-hangul" as const };
    let remaining = 350_000;
    const blocks: HangulBlock[] = [];
    for (const block of result.blocks) {
      remaining -= block.text.length;
      if (remaining < 0 || blocks.length >= 10_000) return { blocks, issue: "limit" };
      blocks.push(block);
    }
    return { ...result, blocks };
  } catch { return { blocks: [], issue: "unavailable" }; }
}
