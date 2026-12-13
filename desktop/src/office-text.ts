import { load } from "cheerio";
import { fromBufferPromise } from "yauzl";
import type { HangulText, HangulBlock } from "./hangul-text.ts";

// Read only the text-bearing XML parts, in a resource-limited worker. Never follow
// external relationships, evaluate formulas, or extract embedded files to disk.
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
function xml(data: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(data)) throw new Error("Unsupported XML");
  return load(data, { xml: true });
}
function word(data: string) {
  const $ = xml(data);
  $("w\\:del, w\\:instrText, w\\:drawing, w\\:object").remove();
  $("w\\:vanish").each((_, node) => {
    $(node).closest("w\\:r").remove();
  });
  const blocks: HangulBlock[] = [];
  let paragraph = 0,
    table = 0;
  $("w\\:body")
    .children()
    .each((_, el) => {
      const read = (node: typeof el) =>
        clean(
          $(node)
            .find("w\\:t")
            .toArray()
            .map((t) => $(t).text())
            .join(""),
        );
      if (el.name === "w:p") {
        const text = read(el);
        if (text) blocks.push({ text, locator: "문단 " + ++paragraph });
      } else if (el.name === "w:tbl") {
        ++table;
        $(el)
          .children("w\\:tr")
          .each((i, row) => {
            const text = $(row).children("w\\:tc").toArray().map(read).filter(Boolean).join(" | ");
            if (text) blocks.push({ text, locator: "표 " + table + " · " + (i + 1) + "행" });
          });
      }
    });
  return { blocks };
}

function workbook(files: Map<string, string>): HangulText {
  const book = xml(files.get("xl/workbook.xml") ?? "");
  const rel = xml(files.get("xl/_rels/workbook.xml.rels") ?? "");
  const sheets = new Map<string, string>();
  rel("Relationship").each((_, el) => {
    const target = rel(el)
      .attr("Target")
      ?.replace(/^\/xl\//, "");
    const id = rel(el).attr("Id");
    if (target && id && /^worksheets\/sheet\d+\.xml$/.test(target)) sheets.set(id, "xl/" + target);
  });
  const strings = xml(files.get("xl/sharedStrings.xml") ?? "");
  const dictionary = strings("si")
    .toArray()
    .map((el) => clean(strings(el).find("t").text()));
  const blocks: HangulBlock[] = [];
  let partial = false;
  for (const sheet of book("sheet").toArray()) {
    if (/hidden/i.test(book(sheet).attr("state") ?? "")) continue;
    const name = (book(sheet).attr("name") ?? "시트").slice(0, 40);
    const path = sheets.get(book(sheet).attr("r:id") ?? "");
    if (!path || !files.has(path)) {
      partial = true;
      continue;
    }
    const $ = xml(files.get(path)!);
    const hidden = $("col[hidden='1'], col[hidden='true']")
      .toArray()
      .map((el) => [Number($(el).attr("min")), Number($(el).attr("max"))]);
    for (const row of $("sheetData > row").toArray()) {
      if (/^(?:true|1)$/.test($(row).attr("hidden") ?? "")) continue;
      const n = $(row).attr("r");
      if (!n || !/^\d{1,7}$/.test(n)) {
        partial = true;
        continue;
      }
      const cells: string[] = [];
      for (const cell of $(row).children("c").toArray()) {
        const node = $(cell);
        const column = node.attr("r")?.match(/^[A-Z]{1,3}/)?.[0];
        if (!column) {
          partial = true;
          continue;
        }
        const index = [...column].reduce((value, c) => value * 26 + c.charCodeAt(0) - 64, 0);
        if (hidden.some(([start, end]) => start <= index && index <= end)) continue;
        const type = node.attr("t") ?? "n";
        const raw = node.children("v").text();
        // Styled numbers may be date serials, percentages or times. Do not guess units.
        if (
          node.children("f").length ||
          (type === "n" && Number(node.attr("s"))) ||
          !["n", "s", "inlineStr", "str", "d"].includes(type)
        ) {
          partial = true;
          continue;
        }
        const value =
          type === "s"
            ? /^\d+$/.test(raw)
              ? dictionary[Number(raw)]
              : ""
            : type === "inlineStr"
              ? node.find("is t").text()
              : raw;
        if (value && clean(value)) cells.push(clean(value));
      }
      if (cells.length) blocks.push({ text: cells.join(" | "), locator: name + " · " + n + "행" });
      if (blocks.length >= 5000) return { blocks, issue: "limit" };
    }
  }
  return { blocks, issue: partial ? "limit" : undefined };
}

export async function readOfficeText(bytes: Buffer, type: "docx" | "xlsx"): Promise<HangulText> {
  try {
    const archive = await fromBufferPromise(bytes, { lazyEntries: true, autoClose: false, strictFileNames: true });
    const files = new Map<string, string>();
    try {
      if (archive.entryCount > 3000) return { blocks: [], issue: "limit" };
      let budget = 10 * 1024 * 1024;
      for await (const entry of archive.eachEntry()) {
        if (
          type === "docx"
            ? entry.fileName !== "word/document.xml"
            : !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(
                entry.fileName,
              )
        )
          continue;
        if (entry.isEncrypted()) return { blocks: [], issue: "protected" };
        if (files.has(entry.fileName) || files.size >= 60 || entry.uncompressedSize > budget)
          return { blocks: [], issue: "limit" };
        const chunks: Buffer[] = [];
        for await (const chunk of await archive.openReadStreamPromise(entry)) {
          budget -= chunk.length;
          if (budget < 0) return { blocks: [], issue: "limit" };
          chunks.push(chunk);
        }
        files.set(entry.fileName, Buffer.concat(chunks).toString("utf8"));
      }
    } finally {
      archive.close();
    }
    const result: HangulText = type === "docx" ? word(files.get("word/document.xml") ?? "") : workbook(files);
    const blocks: HangulBlock[] = [];
    let remaining = 250_000;
    for (const block of result.blocks) {
      remaining -= block.text.length;
      if (remaining < 0 || blocks.length >= 5000) return { blocks, issue: "limit" };
      blocks.push(block);
    }
    return result;
  } catch {
    return { blocks: [], issue: "unavailable" };
  }
}
