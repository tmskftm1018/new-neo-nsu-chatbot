import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { createWorker, PSM } from "tesseract.js";
import { imageScheduleSignature, studentApplicationImageDates, studentApplicationImageRange } from "./notice-deadline.ts";

const worker = await createWorker(["kor", "eng"], 1, {
  cacheMethod: "none",
  langPath: fileURLToPath(new URL("./renderer/ocr/", import.meta.url)),
  errorHandler: error => { throw error; },
});
try {
  const image = Buffer.from(workerData.bytes);
  const needBlocks = workerData.checkDeadlines || workerData.checkStudentApplication;
  const { data } = await worker.recognize(image, {}, { text: true, blocks: needBlocks });
  const confirmed: string[] = [];
  if (needBlocks && data.confidence >= 55) {
    const lines = data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)) ?? [];
    async function reread(bbox: (typeof lines)[number]["bbox"]) {
      const left = Math.max(0, bbox.x0 - 15);
      const top = Math.max(0, bbox.y0 - 7);
      const rectangle = { left, top, width: bbox.x1 - left + 15, height: bbox.y1 - top + 7 };
      return (await worker.recognize(image, { rectangle })).data;
    }
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
    if (workerData.checkDeadlines) {
      const candidates = lines.filter(line => line.confidence >= 70 && imageScheduleSignature(line.text)).slice(0, 3);
      for (const { text, bbox } of candidates) {
        const second = await reread(bbox);
        if (second.confidence >= 68 && imageScheduleSignature(second.text) === imageScheduleSignature(text)) {
          confirmed.push(text.replace(/\s+/g, " ").trim());
        }
      }
    }
    if (workerData.checkStudentApplication) {
      const range = studentApplicationImageRange(data.text.replace(/\s+/g, " ").trim());
      const header = lines.findIndex(line => /신청\s*기간/.test(line.text));
      if (range && header >= 0) {
        const keys = [range.startKey, range.endKey];
        const rows = lines.slice(header, header + 6);
        const dateRows = keys.map(key => rows.find(line => line.confidence >= 70 &&
          studentApplicationImageDates(line.text).some(date => date.key === key)));
        let matched = 0;
        for (const line of new Set(dateRows)) {
          if (!line) continue;
          const second = await reread(line.bbox);
          if (second.confidence < 68) continue;
          const dates = studentApplicationImageDates(second.text);
          matched += keys.filter((key, index) => dateRows[index] === line && dates.some(date => date.key === key)).length;
        }
        if (matched === keys.length) confirmed.push(range.quote);
      }
    }
  }
  parentPort?.postMessage({ text: data.confidence >= 55 ? data.text : "", confirmed });
} finally {
  await worker.terminate();
}
