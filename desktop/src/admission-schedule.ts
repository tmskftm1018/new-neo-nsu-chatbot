import type { Bbox, Line, Page, Worker } from "tesseract.js";

export type AdmissionOnlineDates = { start: string; end: string; clock: string };
export type AdmissionOnlineRow = { dates: AdmissionOnlineDates; quote: string };
export type AdmissionDocumentMethod = "visit" | "mail";
export type AdmissionDocumentDate = { method: "visit"; end: string; clock: string } | { method: "mail"; end: string };
export type AdmissionDocumentRow = { date: AdmissionDocumentDate; quote: string };
export type AdmissionSelectionEvent = "announcement" | "registration";
export type AdmissionSelectionDate = { event: "announcement"; day: string; clock: string } | { event: "registration"; start: string; day: string; clock: string };
export type AdmissionSelectionRow = { date: AdmissionSelectionDate; quote: string };
export type AdmissionTable = { page: number; kind: "application" | "first-selection" };

export function firstSelectionEvents(question: string): AdmissionSelectionEvent[] {
  if (!/(?:최초|첫)\s*(?:합격|발표|등록)/.test(question) ||
    !/언제|며칠|몇\s*시|날짜|일정|시간|시각|기간|마감|기한|시작|개시/.test(question) ||
    /충원|추가\s*합격|예비|합격\s*여부|합격했|조회|등록금|등록\s*(?:방법|절차|취소)|맞(?:아|나요|는지)/.test(question)) return [];
  const announcement = /발표/.test(question);
  const registration = /등록/.test(question);
  return announcement === registration ? ["announcement", "registration"] : announcement ? ["announcement"] : ["registration"];
}

export function admissionDocumentMethods(question: string): AdmissionDocumentMethod[] {
  if (!/추가\s*서류|서류\s*제출/.test(question) || !/언제|며칠|몇\s*[시일]|기간|날짜|마감|기한|일정|시각|소인/.test(question) ||
    /원서\s*접수|면접|실기|합격|등록|맞(?:아|나요|는지)/.test(question)) return [];
  const visit = /방문|직접|가져가|들고\s*가/.test(question);
  const mail = /우편|등기|소인/.test(question);
  return visit === mail ? ["visit", "mail"] : visit ? ["visit"] : ["mail"];
}

export function asksAdmissionOnlineSchedule(question: string) {
  return /원서\s*접수/.test(question) && /언제|기간|마감|시작|날짜|시각|일정|몇\s*시/.test(question) &&
    !/서류|면접|실기|등록|합격|전형료|방법|링크|가군|나군|다군|바뀌|맞(?:아|나요|는지)/.test(question);
}

const dateRange = /(?<!\d)(20\d{2})\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)\s*[.일]?\s*(?:\([월화수목금토일](?:요일)?\))?\s*[~∼〜–—-]\s*(?:(20\d{2})\s*[.년/-]\s*)?(?:(\d{1,2})\s*[.월/-]\s*(?=\d))?(\d{1,2})(?![\d:])\s*[.일]?\s*(?:\([월화수목금토일](?:요일)?\))?/g;

function calendarDay(year: string, month: string, day: string) {
  const value = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return value.getUTCFullYear() === Number(year) && value.getUTCMonth() + 1 === Number(month) && value.getUTCDate() === Number(day)
    ? value.toISOString().slice(0, 10) : undefined;
}

export function admissionDateRange(text: string) {
  const ranges = [...text.normalize("NFKC").matchAll(dateRange)];
  if (ranges.length !== 1) return undefined;
  const [, year, month, day, endYear, endMonth, endDay] = ranges[0];
  const start = calendarDay(year, month, day);
  const end = calendarDay(endYear ?? year, endMonth ?? month, endDay);
  return start && end && start <= end ? { start, end } : undefined;
}

function timesIn(text: string) {
  return [...text.normalize("NFKC").matchAll(/(?<!\d)([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?!\d)/g)]
    .map(([, hours, minutes]) => hours.padStart(2, "0") + ":" + minutes);
}

function lines(page: Page) {
  return page.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines))
    .filter(line => line.confidence >= 60) ?? [];
}

type CellText = Pick<Line, "text" | "bbox">;
const center = (line: CellText) => (line.bbox.y0 + line.bbox.y1) / 2;
const height = (line: CellText) => line.bbox.y1 - line.bbox.y0;
const cellLabel = (value: string) => value.replace(/[^가-힣]/g, "");

function cropRectangle(bbox: Bbox, width: number, imageHeight: number, padding = 0) {
  const left = Math.max(0, Math.floor(bbox.x0 - padding));
  const top = Math.max(0, Math.floor(bbox.y0 - padding));
  return { left, top, width: Math.min(width, Math.ceil(bbox.x1 + padding)) - left,
    height: Math.min(imageHeight, Math.ceil(bbox.y1 + padding)) - top };
}

async function readLabels(ocr: Worker, image: Buffer, width: number, imageHeight: number, fraction: number) {
  const { PSM } = await import("tesseract.js");
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const rectangle = cropRectangle({ x0: 0, y0: 0, x1: width * fraction, y1: imageHeight }, width, imageHeight);
  return lines((await ocr.recognize(image, { rectangle }, { text: true, blocks: true })).data);
}

function entryLabels(labels: Line[]): CellText[] {
  const entries: CellText[] = labels.filter(line => cellLabel(line.text) === "원서접수");
  for (const first of labels.filter(line => cellLabel(line.text) === "원서")) {
    const second = labels.find(line => cellLabel(line.text) === "접수" && line.bbox.y0 >= first.bbox.y1 &&
      line.bbox.y0 - first.bbox.y1 < height(first) && Math.abs(line.bbox.x0 - first.bbox.x0) < height(first) / 2);
    if (second) entries.push({ text: first.text.trim() + " " + second.text.trim(), bbox: {
      x0: Math.min(first.bbox.x0, second.bbox.x0), y0: first.bbox.y0, x1: Math.max(first.bbox.x1, second.bbox.x1), y1: second.bbox.y1,
    } });
  }
  return entries;
}

function columnBorders(pixels: Uint8ClampedArray, width: number, height: number, after: number) {
  const strokes: number[] = [];
  for (let x = after; x < width; x++) {
    let shaded = 0;
    for (let y = 0; y < height; y++) {
      const offset = (y * width + x) * 4;
      if (Math.min(pixels[offset], pixels[offset + 1], pixels[offset + 2]) < 235) shaded++;
    }
    if (shaded >= height * .85) strokes.push(x);
  }
  return strokes.filter((x, index) => index === 0 || x > strokes[index - 1] + 1);
}

function adjacentDateCell(label: CellText, width: number, imageHeight: number, pixelsAt: (top: number, height: number) => Uint8ClampedArray) {
  const y = center(label);
  const band = cropRectangle({ x0: label.bbox.x1 + width * .018, x1: width * .96,
    y0: y - height(label) * 2.8, y1: y + height(label) * 2.8 }, width, imageHeight);
  const [left, right] = columnBorders(pixelsAt(band.top, band.height), width, band.height, band.left);
  if (left === undefined || right === undefined || right - left < height(label) * 6) return undefined;
  return { band, cell: { x0: left + 4, x1: right - 4, y0: band.top + 4, y1: band.top + band.height - 4 } };
}

async function rereadCellLines(
  ocr: Worker, image: Buffer, cell: Bbox, width: number, imageHeight: number, accepts: ((text: string) => boolean)[],
) {
  const { PSM } = await import("tesseract.js");
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
  const rectangle = cropRectangle(cell, width, imageHeight);
  const { data } = await ocr.recognize(image, { rectangle }, { text: true, blocks: true });
  if (data.confidence < 68) return undefined;
  const found = lines(data);
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
  const readings: { first: string; second: string }[] = [];
  for (const accept of accepts) {
    const matches = found.filter(line => accept(line.text));
    if (matches.length !== 1) return undefined;
    const [line] = matches;
    const rectangle = cropRectangle({ ...line.bbox, x0: cell.x0, x1: cell.x1 }, width, imageHeight, 3);
    const { data: repeat } = await ocr.recognize(image, { rectangle });
    if (repeat.confidence < 68) return undefined;
    readings.push({ first: line.text.trim(), second: repeat.text.trim() });
  }
  return readings;
}

export async function recognizeAdmissionApplicationRows(
  ocr: Worker, image: Buffer, width: number, imageHeight: number,
  pixelsAt: (top: number, height: number) => Uint8ClampedArray,
) {
  const labels = await readLabels(ocr, image, width, imageHeight, .35);
  const online = await recognizeAdmissionOnlineRow(ocr, image, width, imageHeight, pixelsAt, labels).catch(() => undefined);
  const documents = await recognizeAdmissionDocumentRows(ocr, image, width, imageHeight, pixelsAt, labels).catch(() => []);
  return { online, documents };
}

async function recognizeAdmissionOnlineRow(
  ocr: Worker, image: Buffer, width: number, imageHeight: number,
  pixelsAt: (top: number, height: number) => Uint8ClampedArray, labels: Line[],
): Promise<AdmissionOnlineRow | undefined> {
  const { PSM } = await import("tesseract.js");
  const rectangle = (bbox: Bbox, padding = 0) => cropRectangle(bbox, width, imageHeight, padding);
  const anchors = entryLabels(labels);
  const onlineLabels = labels.filter(line => /^(?:인터넷|온라인)$/.test(cellLabel(line.text)));
  const candidates = onlineLabels.flatMap(online =>
    anchors.filter(anchor => anchor.bbox.x1 < online.bbox.x0 &&
      Math.abs(center(anchor) - center(online)) <= Math.max(height(anchor), height(online))).map(label => ({ label, online })));
  if (!candidates.length && onlineLabels.length <= 3) {
    for (const online of onlineLabels) {
      const first = labels.find(line => cellLabel(line.text) === "원서" && line.bbox.x1 < online.bbox.x0 &&
        center(line) <= center(online) && center(online) - center(line) <= height(line));
      if (!first) continue;
      const bbox = { x0: first.bbox.x0 - height(first) * 1.1, x1: first.bbox.x1 + height(first) * 1.1,
        y0: first.bbox.y0 - height(first) * .45, y1: center(online) + height(online) * 1.8 };
      const { data } = await ocr.recognize(image, { rectangle: rectangle(bbox) });
      if (data.confidence >= 68 && cellLabel(data.text) === "원서접수") candidates.push({ label: { text: "원서 접수", bbox }, online });
    }
  }
  if (candidates.length !== 1) return undefined;
  const [{ label, online }] = candidates;
  const position = adjacentDateCell(online, width, imageHeight, pixelsAt);
  if (!position) return undefined;
  const { band, cell: dateCell } = position;
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
  const first = (await ocr.recognize(image, { rectangle: rectangle({ ...dateCell,
    y0: center(online) - height(online) * 1.25, y1: center(online) + height(online) * 1.25 }) })).data;
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const second = (await ocr.recognize(image, { rectangle: rectangle(dateCell) })).data;
  const dates = admissionDateRange(first.text);
  const reread = admissionDateRange(second.text);
  if (!dates || reread?.start !== dates.start || reread.end !== dates.end || first.confidence < 68 || second.confidence < 68) return undefined;

  const notes = lines((await ocr.recognize(image, { rectangle: rectangle({
    x0: dateCell.x1 + 8, x1: width * .96, y0: band.top, y1: band.top + band.height,
  }) }, { text: true, blocks: true })).data);
  const timeLines = notes.filter(line => /까지|마감/.test(line.text) && timesIn(line.text).length);
  const firstTimes = timesIn(first.text);
  const secondTimes = timesIn(second.text);
  const clocks = new Set([...firstTimes, ...secondTimes, ...timeLines.flatMap(line => timesIn(line.text))]);
  if (clocks.size !== 1) return undefined;
  const [clock] = clocks;
  let timeQuote = "";
  if (!(firstTimes.includes(clock) && secondTimes.includes(clock) && /까지|마감/.test(first.text))) {
    const time = timeLines.find(line => timesIn(line.text).length === 1);
    if (!time) return undefined;
    await ocr.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
    const crop = (await ocr.recognize(image, { rectangle: rectangle(time.bbox, 6) })).data;
    const times = timesIn(crop.text);
    if (crop.confidence < 68 || times.length !== 1 || times[0] !== clock) return undefined;
    timeQuote = time.text.trim();
  }
  const quote = [label.text, online.text, first.text, timeQuote].map(part => part.replace(/\s+/g, " ").trim()).filter(Boolean).join(" · ");
  return { dates: { ...dates, clock }, quote };
}

const postalRule = /(?:우체국)?(?:우편)?소인(?:분|일)?까지인정/;

export function confirmedAdmissionDocumentDate(
  method: AdmissionDocumentMethod, firstDate: string, secondDate: string, firstRule = "", secondRule = "",
): AdmissionDocumentDate | undefined {
  const first = admissionDateRange(firstDate);
  const second = admissionDateRange(secondDate);
  if (!first || first.start !== second?.start || first.end !== second.end) return undefined;
  const firstClocks = timesIn(firstDate);
  const secondClocks = timesIn(secondDate);
  if (method === "mail") {
    return !firstClocks.length && !secondClocks.length && postalRule.test(cellLabel(firstRule)) && postalRule.test(cellLabel(secondRule))
      ? { method, end: first.end } : undefined;
  }
  const deadlineTime = /\d{1,2}\s*:\s*\d{2}\s*까지/;
  return firstClocks.length === 1 && secondClocks.length === 1 && firstClocks[0] === secondClocks[0] &&
    deadlineTime.test(firstDate.normalize("NFKC")) && deadlineTime.test(secondDate.normalize("NFKC"))
    ? { method, end: first.end, clock: firstClocks[0] } : undefined;
}

async function recognizeAdmissionDocumentRows(
  ocr: Worker, image: Buffer, width: number, imageHeight: number,
  pixelsAt: (top: number, height: number) => Uint8ClampedArray, labels: Line[],
): Promise<AdmissionDocumentRow[]> {
  const methods = labels.flatMap(label => {
    const name = cellLabel(label.text);
    const method = name === "방문" ? "visit" : name === "등기우편" ? "mail" : undefined;
    return method ? [{ method, label } as const] : [];
  });
  const groups = labels.filter(label => /^(?:추가서류|추가서류제출)$/.test(cellLabel(label.text)))
    .filter(label => cellLabel(label.text) === "추가서류제출" || labels.some(next =>
      cellLabel(next.text) === "제출" && next.bbox.y0 >= label.bbox.y1 && next.bbox.y0 - label.bbox.y1 <= height(label) &&
      Math.abs((next.bbox.x0 + next.bbox.x1) - (label.bbox.x0 + label.bbox.x1)) <= height(label),
    ));
  if (methods.length !== 2 || methods[0].method === methods[1].method || groups.length !== 1) return [];
  const [group] = groups;
  const [first, second] = methods.map(({ label }) => label).sort((a, b) => center(a) - center(b));
  const firstX = (first.bbox.x0 + first.bbox.x1) / 2;
  const secondX = (second.bbox.x0 + second.bbox.x1) / 2;
  if (center(group) <= center(first) || center(group) >= center(second) ||
    Math.abs(firstX - secondX) > Math.max(height(first), height(second)) ||
    group.bbox.x1 >= Math.min(first.bbox.x0, second.bbox.x0) ||
    center(second) - center(first) > imageHeight * .2) return [];

  const rows: AdmissionDocumentRow[] = [];
  for (const { method, label } of methods) {
    const position = adjacentDateCell(label, width, imageHeight, pixelsAt);
    if (!position) continue;
    const fields = [(text: string) => Boolean(admissionDateRange(text))];
    if (method === "mail") fields.push(text => postalRule.test(cellLabel(text)));
    const readings = await rereadCellLines(ocr, image, position.cell, width, imageHeight, fields);
    if (!readings) continue;
    const [dates, postalNote] = readings;
    const date = confirmedAdmissionDocumentDate(method, dates.first, dates.second, postalNote?.first, postalNote?.second);
    if (date) rows.push({ date, quote: ["추가서류 제출", label.text.trim(), dates.first, postalNote?.first].filter(Boolean).join(" · ") });
  }
  return rows;
}

function selectionDate(event: AdmissionSelectionEvent, text: string): AdmissionSelectionDate | undefined {
  const clean = text.normalize("NFKC").trim();
  if (event === "registration") {
    const range = admissionDateRange(clean);
    const match = [...clean.matchAll(dateRange)][0];
    if (!range || match.index !== 0) return undefined;
    const tail = clean.slice(match[0].length);
    const [clock] = timesIn(tail);
    return /^\s*\d{1,2}\s*:\s*\d{2}\s*까지[.\s]*$/.test(tail) && clock ? { event, start: range.start, day: range.end, clock } : undefined;
  }
  const match = /^(20\d{2})\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})\s*[.일]?\s*(?:\([월화수목금토일](?:요일)?\))?\s*(\d{1,2}\s*:\s*\d{2})[.\s]*$/.exec(clean);
  if (!match) return undefined;
  const [, year, month, date, time] = match;
  const day = calendarDay(year, month, date);
  const [clock] = timesIn(time);
  return day && clock ? { event, day, clock } : undefined;
}

export function confirmedAdmissionSelectionDate(event: AdmissionSelectionEvent, first: string, second: string): AdmissionSelectionDate | undefined {
  const date = selectionDate(event, first);
  const reread = selectionDate(event, second);
  return date && reread?.day === date.day && reread.clock === date.clock &&
    (date.event === "announcement" || (reread.event === "registration" && reread.start === date.start)) ? date : undefined;
}

function rowBorders(pixels: Uint8ClampedArray, width: number, imageHeight: number, left: number, right: number) {
  const borders: number[] = [];
  for (let y = 0; y < imageHeight; y++) {
    let shaded = 0;
    for (let x = left; x < right; x++) {
      const offset = (y * width + x) * 4;
      if (Math.min(pixels[offset], pixels[offset + 1], pixels[offset + 2]) < 235) shaded++;
    }
    if (shaded >= (right - left) * .85) borders.push(y);
  }
  return borders;
}

function firstSelectionLabels(labels: Line[]) {
  const output: { label: CellText; event: AdmissionSelectionEvent }[] = [];
  for (const label of labels) {
    const text = cellLabel(label.text);
    if (text === "최초합격자발표") output.push({ label, event: "announcement" });
    if (text === "최초합격자등록기간") output.push({ label, event: "registration" });
    if (text !== "최초합격자") continue;
    const following = labels.filter(row => row.bbox.y0 >= label.bbox.y1 && row.bbox.y0 - label.bbox.y1 <= height(label) &&
      Math.abs((row.bbox.x0 + row.bbox.x1) - (label.bbox.x0 + label.bbox.x1)) <= height(label));
    if (following.length !== 1) continue;
    const [line] = following;
    const tail = cellLabel(line.text);
    if (tail === "발표" || tail === "등록기간") output.push({ event: tail === "발표" ? "announcement" : "registration",
      label: { text: label.text.trim() + " " + line.text.trim(), bbox: {
        x0: Math.min(label.bbox.x0, line.bbox.x0), x1: Math.max(label.bbox.x1, line.bbox.x1), y0: label.bbox.y0, y1: line.bbox.y1,
      } },
    });
  }
  return output;
}

export async function recognizeAdmissionSelectionRows(
  ocr: Worker, image: Buffer, width: number, imageHeight: number,
  pixelsAt: (top: number, height: number) => Uint8ClampedArray,
): Promise<AdmissionSelectionRow[]> {
  const labels = firstSelectionLabels(await readLabels(ocr, image, width, imageHeight, .34));
  if (!labels.length) return [];
  const pixels = pixelsAt(0, imageHeight);
  const result: AdmissionSelectionRow[] = [];
  for (const { label, event } of labels) {
    if (labels.some(row => row.event === event && row.label !== label)) continue;
    const borders = rowBorders(pixels, width, imageHeight, label.bbox.x0, label.bbox.x1);
    const top = borders.findLast(border => border < label.bbox.y0 - 3);
    const bottom = borders.find(border => border > label.bbox.y1 + 3);
    if (top === undefined || bottom === undefined || bottom - top < height(label) * 2 || bottom - top > imageHeight * .24) continue;
    const scanHeight = Math.floor((bottom - top) / 3);
    const [left, right] = columnBorders(pixelsAt(top + 4, scanHeight), width, scanHeight, label.bbox.x1 + 8);
    if (left === undefined || right === undefined || right - left < height(label) * 4) continue;
    // The registration label can span the date and instructions cells.
    const dateBottom = rowBorders(pixels, width, imageHeight, left + 6, right - 6)
      .find(border => border > top + 6 && border <= bottom) ?? bottom;
    if (dateBottom - top < height(label)) continue;
    const cell = { x0: left + 4, x1: right - 4, y0: top + 4, y1: dateBottom - 4 };
    const readings = await rereadCellLines(ocr, image, cell, width, imageHeight, [text => Boolean(selectionDate(event, text))]);
    if (!readings) continue;
    const [{ first, second }] = readings;
    const date = confirmedAdmissionSelectionDate(event, first, second);
    if (date) result.push({ date, quote: label.text.trim() + " · " + first });
  }
  return result;
}
