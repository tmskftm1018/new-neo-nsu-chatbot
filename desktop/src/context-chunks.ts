import type { Passage } from "./documents.ts";
import type { SemanticSearch } from "./semantic-search.ts";
import { rankPassages } from "./retrieval.ts";
import { academicTerm } from "./academic-notices.ts";

export const sourceOf = new WeakMap<Passage, { text: string; offset: number }>();
// Main parsers keep their untouched parent passage. Only the retrieval
// context gets smaller slices. Headers are navigation aids, not quotations.
export function contextChunks(row: Passage): Passage[] {
  const { tableRows, ...source } = row;
  if (row.extraction || row.kind !== "official") return [source];
  const table = (tableRows ?? []).filter(t => t.grid && row.text.startsWith(t.text, t.start));
  function slice(text: string, start: number, tableHeader?: string) {
    const chunk = { ...source, text, tableHeader };
    sourceOf.set(chunk, { text: row.text, offset: row.text.indexOf(text, start) });
    return chunk;
  }
  const snippets: Passage[] = [];
  if (table.length) {
    let cursor = 0;
    function narrative(end: number) {
      const text = row.text.slice(cursor, end).trim();
      if (!text) return;
      const start = row.text.indexOf(text, cursor);
      for (const chunk of contextChunks({...source, text})) {
        sourceOf.set(chunk, {text:row.text, offset:start+(sourceOf.get(chunk)?.offset ?? 0)});
        snippets.push(chunk);
      }
    }
    for (const t of table) {
      narrative(t.start);
      if (!t.heading) {
        const chunk = slice(t.text, t.start, t.header);
        chunk.tableRow = t.grid;
        snippets.push(chunk);
      }
      cursor = t.start + t.text.length;
    }
    narrative(row.text.length);
    return snippets;
  }
  if (row.text.length <= 540) return [source];
  const points = [
    ...row.text.matchAll(
      /(?<=[가-힣][.!?。])\s+|\s+(?=[○●■◆▶□•]|[가나다라마바사아자차카타파하]\.\s+|\d{1,2}[.)]\s+[가-힣]|(?:신청|접수|제출|지원)\s*(?:기간|대상|방법|자격|서류)\s*[:：])/g,
    ),
  ]
    .filter(
      (m) =>
        !/^(?:단[,\s]|다만|예외|제외|불가|이상|이하|미만|초과|하지\s*않)/.test(
          row.text.slice(m.index + m[0].length),
        ),
    )
    .map((m) => m.index);
  let start = 0;
  while (start < row.text.length) {
    const remaining = row.text.length - start;
    let end = row.text.length;
    let forced = false;
    if (remaining > 540) {
      const candidates = points.filter((i) => i >= start + 180 && i <= start + 510);
      end = candidates.at(-1) ?? -1;
      if (end < 0) {
        end = row.text.lastIndexOf(" ", start + 500);
        if (end < start + 240) end = start + 500;
        if (/[\uD800-\uDBFF]/.test(row.text[end - 1])) end--;
        forced = true;
      }
    }
    const text = row.text.slice(start, end).trim();
    if (text) snippets.push(slice(text, start));
    if (end >= row.text.length) break;
    if (forced) {
      const space = row.text.indexOf(" ", end - 100);
      start = space >= 0 && space < end - 45 ? space + 1 : end - 80;
      if (/[\uDC00-\uDFFF]/.test(row.text[start])) start--;
    } else start = end;
  }
  return snippets;
}

export function uniqueChunks(rows: Passage[]) {
  const unique = new Map<string, Passage>();
  for (const row of rows.flatMap(contextChunks)) {
    const key = JSON.stringify([
      row.publisherUrl,
      row.url,
      row.title,
      row.page,
      row.locator,
      row.fileName,
      row.extraction,
      row.tableHeader,
      row.tableRow,
      row.text,
    ]);
    if (!unique.has(key)) unique.set(key, row);
  }
  return [...unique.values()];
}

const embedText = (p: Passage) =>
  [p.title.slice(0, 48), p.tableRow?.caption, p.tableHeader?.slice(0, 90),
    p.tableRow?.merged?.map(m=>m.value).join(" ").slice(0,60), p.text].filter(Boolean).join(" ").slice(0, 340);
export async function rerankChunks(rows: Passage[], query: string, hints: string, semantic?: SemanticSearch) {
  const ordered = rankPassages(rows, query, hints);
  if (!semantic || ordered.length < 2) return ordered;
  const wanted = academicTerm(query, true);
  const eligible = ordered.filter((p) => {
    const actual = academicTerm(p.title, true);
    return (
      p.kind === "official" &&
      !p.extraction &&
      (!wanted || !actual || (wanted.year === actual.year && wanted.semester === actual.semester))
    );
  });
  // Include more than just lexical leaders. Sample unrepresented sources
  // before spending the remaining vector budget on similar paragraphs.
  const representatives = new Map<string, Passage>();
  for (const p of eligible) {
    const id = p.publisherUrl ?? p.url ?? p.title;
    if (!representatives.has(id)) representatives.set(id, p);
  }
  const pool = [...new Set([...eligible.slice(0, 10), ...representatives.values(), ...eligible])].slice(0, 24);
  if (pool.length < 2) return ordered;
  const signals = await semantic(query, pool.map(embedText), "chunks");
  if (signals.size < 2) return ordered;
  const byMeaning = pool
    .filter((p) => signals.has(embedText(p)))
    .sort((a, b) => signals.get(embedText(b))! - signals.get(embedText(a))!);
  const high = signals.get(embedText(byMeaning[0]))!;
  const low = signals.get(embedText(byMeaning.at(-1)!))!;
  if (high < 0.81 || high - low < 0.012) return ordered;
  const ranks = new Map(byMeaning.map((p, i) => [p, i]));
  return ordered
    .map((p, i) => {
      const r = ranks.get(p);
      const share = r === undefined ? 0 : (signals.get(embedText(p))! - low) / (high - low);
      const score = 1 / (10 + i) + (r === undefined ? 0 : (share * 0.85) / (10 + r));
      return { p, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.p);
}
