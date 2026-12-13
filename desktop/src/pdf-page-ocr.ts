import { PSM } from "tesseract.js";
import type { Bbox, Line, Worker } from "tesseract.js";
import type { PdfOcrField } from "./contracts.ts";
import { pdfApplicationLabel, pdfApplicationRole, readPdfApplicationDates } from "./notice-deadline.ts";

const unrelatedLabel = /서류\s*제출|가구원\s*동의|희망\s*근로지|합격\s*발표|등록금|제출\s*(?:마감|기한)|근로\s*(?:기간|일정)/;
const clean = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim();
const compact = (text: string) => clean(text).replace(/\s+/g, "");

function splitField(text: string): PdfOcrField | undefined {
  const value = clean(text);
  const match = pdfApplicationLabel.exec(value);
  if (!match || match.index > 70 || unrelatedLabel.test(value)) return undefined;
  const prefix = value.slice(0, match.index);
  if (/[:~!]|(?<!\d)\d{1,2}[./]\s*\d{1,2}(?!\d)/.test(prefix)) return undefined;
  const label = match[0];
  const tail = value.slice(match.index + label.length).replace(/^[\s|:：·]+/, "").trim();
  if (pdfApplicationLabel.test(tail)) return undefined;
  const role = pdfApplicationRole(label);
  return role ? { role, label, value: tail } : undefined;
}

function signature(field: PdfOcrField) {
  if (field.role === "eligibility") {
    if (field.value.length < 3 || field.value.length > 150 || !/[가-힣]{2}/.test(field.value) ||
      /^(?:별도|추후|문의|자세한|아래|상기)|연락처|개인정보/.test(field.value)) return undefined;
    return compact(field.value).replace(/[.。]$/, "");
  }
  const dates = readPdfApplicationDates(field);
  return dates ? JSON.stringify(dates) : undefined;
}

const height = (bbox: Bbox) => bbox.y1 - bbox.y0;
const center = (bbox: Bbox) => (bbox.y0 + bbox.y1) / 2;
const readingOrder = (a: Line, b: Line) => a.bbox.y0 - b.bbox.y0 || a.bbox.x0 - b.bbox.x0;
const aligned = (a: Bbox, b: Bbox) => Math.abs(center(a) - center(b)) <= Math.min(height(a), height(b)) * .45;

function adjacentLine(lines: Line[], label: Line) {
  const box = label.bbox;
  const sameRow = lines.filter(line => line !== label && line.bbox.x0 >= box.x1 - 2 &&
    line.bbox.x0 - box.x1 <= height(box) * 10 &&
    aligned(line.bbox, box))
    .sort((a, b) => a.bbox.x0 - b.bbox.x0);
  if (sameRow.length) return sameRow[0];
  return lines.find(line => line.bbox.y0 >= box.y1 - 2 && line.bbox.y0 - box.y1 <= height(box) * 1.6 &&
    line.bbox.x0 >= box.x0 - height(box) && line.bbox.x0 <= box.x0 + height(box) * 2.4);
}

export async function readPdfPageFields(ocr: Worker, png: Buffer, width: number, pageHeight: number) {
  const reread = async (box: Bbox, mode = PSM.SINGLE_LINE) => {
    const left = Math.max(0, box.x0 - 10);
    const top = Math.max(0, box.y0 - 6);
    const rectangle = { left, top, width: Math.min(width, box.x1 + 10) - left,
      height: Math.min(pageHeight, box.y1 + 6) - top };
    if (rectangle.width < 5 || rectangle.height < 5) return "";
    await ocr.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await ocr.recognize(png, { rectangle });
    return data.confidence >= 66 ? clean(data.text) : "";
  };
  const verified = new Map<string, PdfOcrField>();
  const confirm = (a: PdfOcrField, b: PdfOcrField | undefined) => {
    if (!b || a.role !== b.role || compact(a.label) !== compact(b.label)) return;
    const key = signature(a);
    if (key && key === signature(b)) verified.set(a.role + "|" + key, b);
  };

  for (const mode of [PSM.AUTO, PSM.SPARSE_TEXT]) {
    await ocr.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await ocr.recognize(png, {}, { text: true, blocks: true });
    if (data.confidence < 52) continue;
    const lines = (data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)) ?? [])
      .filter(line => line.confidence >= 65).sort(readingOrder);
    const labels = lines.flatMap(line => {
      const field = splitField(line.text);
      return field ? [{ line, field }] : [];
    });
    const continuesBelow = (start: Bbox, x: number) => lines.some(line => line.bbox.y0 >= start.y1 &&
      line.bbox.y0 - start.y1 < height(start) * .85 && Math.abs(line.bbox.x0 - x) < height(start) &&
      !splitField(line.text) && !unrelatedLabel.test(line.text));
    for (const { line, field } of labels.slice(0, 5)) {
      if (field.value) {
        if (field.role === "eligibility" && continuesBelow(line.bbox, line.bbox.x0)) continue;
        if (signature(field)) confirm(field, splitField(await reread(line.bbox)));
        continue;
      }
      const valueLine = adjacentLine(lines, line);
      if (!valueLine || splitField(valueLine.text) || unrelatedLabel.test(valueLine.text)) continue;
      if (field.role === "eligibility" && continuesBelow(valueLine.bbox, valueLine.bbox.x0)) continue;
      const full = { ...field, value: clean(valueLine.text) };
      if (!signature(full)) continue;
      const label = splitField(await reread(line.bbox));
      if (!label || label.value) continue;
      const value = await reread(valueLine.bbox);
      confirm(full, { ...label, value });
    }

    // A column may have been recognised on its own. Read the label at the same height
    // only when the original date line is unambiguous, and check it with both modes.
    if (mode === PSM.SPARSE_TEXT) {
      const candidates = lines.filter(line => line.bbox.x0 >= width * .14 && line.confidence >= 75 &&
        readPdfApplicationDates({ role: "period", label: "", value: clean(line.text) })).slice(0, 3);
      for (const line of candidates) {
        const box = line.bbox;
        const neighbor = lines.filter(line => line.bbox.x1 < box.x0 &&
          box.x0 - line.bbox.x1 <= height(box) * 10 && aligned(line.bbox, box) &&
          line.bbox.x1 - line.bbox.x0 >= height(box) * 2).sort((a, b) => b.bbox.x1 - a.bbox.x1)[0];
        if (neighbor && unrelatedLabel.test(neighbor.text)) continue;
        const labelBox = neighbor?.bbox ?? { ...box, x0: Math.max(0, box.x0 - height(box) * 13), x1: box.x0 - 12 };
        const label = splitField(await reread(labelBox));
        if (!label || label.role === "eligibility" || label.value) continue;
        const secondLabel = splitField(await reread(labelBox, PSM.SINGLE_BLOCK));
        if (!secondLabel || secondLabel.value) continue;
        const value = await reread(box);
        confirm({ ...label, value: clean(line.text) }, { ...secondLabel, value });
      }
    }
    if (verified.size) break;
  }
  return [...verified.values()];
}
