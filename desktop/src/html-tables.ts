import type { Cheerio, CheerioAPI } from "cheerio";
import type { Element } from "domhandler";
export const htmlVersion = 2;

// Indices in the stored grid are one-based. "" is an actual blank cell.
// A null slot is covered by a span, never text copied into the quotation.
export type TableRow = {
  table: number; row: number; columns: string[]; cells: (string | null)[];
  caption?: string;
  merged?: { column: number; fromRow: number; fromColumn: number; value: string }[];
};
export type TableLine = { start: number; text: string; header: string; heading?: boolean; grid: TableRow };

// Resolve only a unique, explicit column. Inherited values remain context
// until the originating cell can be cited separately.
export function cellAt(line: TableLine, column: string) {
  if (line.heading) return;
  const {columns,cells} = line.grid;
  const index = columns.indexOf(column);
  if (index >= 0 && columns.lastIndexOf(column) === index) return cells[index] ?? undefined;
}
type Cell = { r: number; c: number; value: string };
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const maxColumns = 32;
const maxRows = 500;
const maxCell = 1000;

function gridFor($: CheerioAPI, table: Element, index: number, remaining: number) {
  const root = $(table);
  const trs = root.find("tr").toArray();
  if (trs.length < 2 || trs.length > remaining) return;
  const caption = clean(root.children("caption").text()).slice(0, 100);
  const matrix: Cell[][] = trs.map(() => []);
  const groupEnds = new Map<Element["parent"], number>();
  trs.forEach((tr, i) => groupEnds.set(tr.parent, i + 1));
  let headers = 0;
  for (const [r, tr] of trs.entries()) {
    const nodes = $(tr).children("th,td");
    const first = clean(nodes.first().text());
    // Many Korean CMS editors use td even for column labels. A plain
    // unlabelled first row must still be available as a data row.
    if (headers === r && ($(tr).parent().is("thead") ||
        (nodes.length && nodes.filter("th:not([scope=row]):not([scope=rowgroup])").length === nodes.length) ||
        (!r && /^(구분|종류|항목|분류|전형명|전형유형|순번|연번|번호|학과명|학년|일자|요일|대상자|대상|모집단위|교과목명|과목명|장학금명|학기|학과|No\.?)$/i.test(first.replace(/\s/g,""))))) headers++;
    let c = 0;
    const end = groupEnds.get(tr.parent)!;
    for (const node of nodes.toArray()) {
      while (matrix[r][c]) c++;
      const rawHeight = Number($(node).attr("rowspan") ?? 1);
      const height = rawHeight === 0 ? end - r : rawHeight;
      const width = Number($(node).attr("colspan") ?? 1);
      if (!Number.isSafeInteger(height) || !Number.isSafeInteger(width) ||
          height < 1 || width < 1 || r + height > end || c + width > maxColumns) return;
      const value = clean($(node).text());
      if (value.length > maxCell) return;
      const cell = { r, c, value };
      for (let y = r; y < r + height; y++) for (let x = c; x < c + width; x++) {
        if (matrix[y][x]) return;
        matrix[y][x] = cell;
      }
      c += width;
    }
  }
  const count = matrix[0].length;
  if (count < 2 || headers === trs.length || headers > 6 ||
      matrix.some(row => row.length !== count || Object.keys(row).length !== count)) return;
  const columns = matrix[0].map((_, c) => {
    const labels = matrix.slice(0, headers).map(row => row[c].value).filter(Boolean);
    return [...new Set(labels)].join(" / ") || (c + 1) + "열";
  });
  const header = columns.join(" | ");
  if (header.length > 480) return;
  const rows = matrix.map((row, r) => {
    const merged: NonNullable<TableRow["merged"]> = [];
    const cells = row.map((cell, c) => {
      if (cell.r === r && cell.c === c) return cell.value;
      merged.push({ column: c + 1, fromRow: cell.r + 1, fromColumn: cell.c + 1, value: cell.value });
      return null;
    });
    const grid: TableRow = { table: index, row: r + 1, columns, cells };
    if (merged.length) grid.merged = merged;
    if (caption) grid.caption = caption;
    return { node: trs[r], heading: r < headers || undefined, grid, header };
  });
  if (rows.some(({grid}) => grid.cells.join(" ").length > 1200 ||
      (grid.merged ?? []).reduce((n,m) => n + m.value.length, 0) > 700)) return;
  return rows;
}

// Annotate the exact DOM rows before splitting paragraphs. Markers are
// removed before returning the text, even when two table rows are identical.
export function htmlText($: CheerioAPI, root: Cheerio<Element>, prefix = "") {
  root.find("p,li,td,th,div,section,h1,h2,h3,h4,dt,dd,br,caption").prepend(" ");
  root.find("br").after(" ");
  const raw = prefix + " " + root.text();
  const plain = () => ({ text: clean(raw), lines: [] as TableLine[] });
  const marker = "\uE000";
  if (raw.includes(marker)) return plain();
  const targets: NonNullable<ReturnType<typeof gridFor>> = [];
  const tables = root.find("table").toArray().slice(0, 40);
  for (const [i, t] of tables.entries()) {
    if ($(t).find("table").length || $(t).is('[role="presentation"],[role="none"]')) continue;
    const rows = gridFor($, t, i + 1, maxRows - targets.length);
    if (rows) targets.push(...rows);
  }
  if (!targets.length) return plain();
  for (const {node} of targets) $(node).prepend(marker).append(marker);
  const parts = (prefix + " " + root.text()).split(marker);
  // Do not leak temporary separators into link labels read later.
  for (const {node} of targets) $(node).contents().filter((_, n) => n.type === "text" && n.data === marker).remove();
  if (parts.length !== targets.length * 2 + 1) return plain();
  const lines: TableLine[] = [];
  let text = "";
  for (const [i, part] of parts.entries()) {
    const value = clean(part);
    if (!value) continue;
    if (text) text += " ";
    if (i % 2) {
      const {heading,grid,header} = targets[(i - 1) / 2];
      if (value !== clean(grid.cells.join(" "))) return plain();
      lines.push({start: text.length, text: value, heading, grid, header});
    }
    text += value;
  }
  return { text, lines };
}
