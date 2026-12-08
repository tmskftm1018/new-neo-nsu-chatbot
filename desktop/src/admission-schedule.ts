import type { Bbox, Line, Page, Worker } from "tesseract.js";

export type AdmissionOnlineDates = { start: string; end: string; clock: string };
export type AdmissionOnlineRow = { dates: AdmissionOnlineDates; quote: string };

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

export async function recognizeAdmissionOnlineRow(
  ocr: Worker, image: Buffer, width: number, imageHeight: number,
  pixelsAt: (top: number, height: number) => Uint8ClampedArray,
): Promise<AdmissionOnlineRow | undefined> {
  const { PSM } = await import("tesseract.js");
  const rectangle = (bbox: Bbox, padding = 0) => {
    const left = Math.max(0, Math.floor(bbox.x0 - padding));
    const top = Math.max(0, Math.floor(bbox.y0 - padding));
    return { left, top, width: Math.min(width, Math.ceil(bbox.x1 + padding)) - left,
      height: Math.min(imageHeight, Math.ceil(bbox.y1 + padding)) - top };
  };
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const labels = lines((await ocr.recognize(image, {
    rectangle: rectangle({ x0: 0, y0: 0, x1: width * .35, y1: imageHeight }),
  }, { text: true, blocks: true })).data);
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
  const band = rectangle({ x0: online.bbox.x1 + width * .018, x1: width * .96,
    y0: center(online) - height(online) * 2.8, y1: center(online) + height(online) * 2.8 });
  const [dateLeft, dateRight] = columnBorders(pixelsAt(band.top, band.height), width, band.height, band.left);
  if (dateLeft === undefined || dateRight === undefined || dateRight - dateLeft < height(online) * 6) return undefined;

  const dateCell = { x0: dateLeft + 4, x1: dateRight - 4, y0: band.top + 4, y1: band.top + band.height - 4 };
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
  const first = (await ocr.recognize(image, { rectangle: rectangle({ ...dateCell,
    y0: center(online) - height(online) * 1.25, y1: center(online) + height(online) * 1.25 }) })).data;
  await ocr.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const second = (await ocr.recognize(image, { rectangle: rectangle(dateCell) })).data;
  const dates = admissionDateRange(first.text);
  const reread = admissionDateRange(second.text);
  if (!dates || reread?.start !== dates.start || reread.end !== dates.end || first.confidence < 68 || second.confidence < 68) return undefined;

  const notes = lines((await ocr.recognize(image, { rectangle: rectangle({
    x0: dateRight + 4, x1: width * .96, y0: band.top, y1: band.top + band.height,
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
