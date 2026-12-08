import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { createWorker, PSM } from "tesseract.js";
import { imageScheduleSignature } from "./notice-deadline.ts";

const worker = await createWorker(["kor", "eng"], 1, {
  cacheMethod: "none",
  langPath: fileURLToPath(new URL("./renderer/ocr/", import.meta.url)),
  errorHandler: error => { throw error; },
});
try {
  const image = Buffer.from(workerData.bytes);
  const { data } = await worker.recognize(image, {}, { text: true, blocks: workerData.checkDeadlines });
  const confirmed: string[] = [];
  if (workerData.checkDeadlines && data.confidence >= 55) {
    const lines = data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)) ?? [];
    const candidates = lines.filter(line => line.confidence >= 70 && imageScheduleSignature(line.text)).slice(0, 3);
    if (candidates.length) await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
    for (const { text, bbox } of candidates) {
      const left = Math.max(0, bbox.x0 - 15);
      const top = Math.max(0, bbox.y0 - 7);
      const rectangle = { left, top, width: bbox.x1 - left + 15, height: bbox.y1 - top + 7 };
      const reread = await worker.recognize(image, { rectangle });
      if (reread.data.confidence >= 68 && imageScheduleSignature(reread.data.text) === imageScheduleSignature(text)) {
        confirmed.push(text.replace(/\s+/g, " ").trim());
      }
    }
  }
  parentPort?.postMessage({ text: data.confidence >= 55 ? data.text : "", confirmed });
} finally {
  await worker.terminate();
}
