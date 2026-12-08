import { parentPort, workerData } from "node:worker_threads";
import { closeSync, openSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getDocumentProxy, getResolvedPDFJS, extractText } from "unpdf";
import { recognizeAdmissionOnlineRow } from "./admission-schedule.ts";
import type { AdmissionOnlineRow } from "./admission-schedule.ts";

async function readFilePages(input: { file: string; length: number; pages: number[]; schedulePage?: number }) {
  const { getDocument, PDFDataRangeTransport } = await getResolvedPDFJS();
  const fd = openSync(input.file, "r");
  function readRange(begin: number, end: number) {
    const chunk = new Uint8Array(end - begin);
    let offset = 0;
    while (offset < chunk.length) {
      const read = readSync(fd, chunk, offset, chunk.length - offset, begin + offset);
      if (!read) throw new Error("Incomplete PDF read");
      offset += read;
    }
    return chunk;
  }
  class LocalFile extends PDFDataRangeTransport {
    requestDataRange(begin: number, end: number) {
      queueMicrotask(() => this.onDataRange(begin, readRange(begin, end)));
    }
  }
  const task = getDocument({
    range: new LocalFile(input.length, readRange(0, Math.min(input.length, 65_536)), true), rangeChunkSize: 65_536,
    disableStream: true, disableAutoFetch: true, maxImageSize: 16_777_216,
  });
  try {
    const pdf = await task.promise;
    const pages: { page: number; text: string; ocr?: boolean; admissionOnlineRow?: AdmissionOnlineRow }[] = [];
    const imageOnly: number[] = [];
    for (const page of input.pages.filter(number => number <= pdf.numPages)) {
      if (page === input.schedulePage) { imageOnly.push(page); continue; }
      const proxy = await pdf.getPage(page);
      const content = await proxy.getTextContent();
      const text = content.items.flatMap(item => "str" in item ? [item.str] : []).join(" ").trim();
      if (text) pages.push({ page, text: text.slice(0, 20_000) });
      else if (imageOnly.length < 2) imageOnly.push(page);
      proxy.cleanup();
    }
    if (imageOnly.length) {
      try {
        const { createCanvas, DOMMatrix, ImageData, Path2D } = await import("@napi-rs/canvas");
        Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
        const { createWorker } = await import("tesseract.js");
        const ocr = await createWorker(["kor", "eng"], 1, {
          cacheMethod: "none", langPath: fileURLToPath(new URL("./renderer/ocr/", import.meta.url)),
          errorHandler: error => { throw error; },
        });
        try {
          for (const page of imageOnly) {
            const proxy = await pdf.getPage(page);
            const base = proxy.getViewport({ scale: 1 });
            const viewport = proxy.getViewport({ scale: Math.min(3, 2200 / Math.max(base.width, base.height)) });
            const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
            const context = canvas.getContext("2d");
            await proxy.render({
              canvas: canvas as unknown as HTMLCanvasElement,
              canvasContext: context as unknown as CanvasRenderingContext2D,
              viewport,
            }).promise;
            const image = canvas.toBuffer("image/png");
            if (page === input.schedulePage) {
              const row = await recognizeAdmissionOnlineRow(ocr, image, canvas.width, canvas.height,
                (top, height) => context.getImageData(0, top, canvas.width, height).data);
              if (row) pages.push({ page, text: row.quote, ocr: true, admissionOnlineRow: row });
              proxy.cleanup();
              continue;
            }
            const { data } = await ocr.recognize(image);
            if (data.confidence >= 55 && data.text.trim()) pages.push({ page, text: data.text.slice(0, 20_000), ocr: true });
            proxy.cleanup();
          }
        } finally { await ocr.terminate(); }
      } catch { /* Preserve extracted text and the official PDF link when rasterisation is unavailable. */ }
    }
    return pages;
  } finally {
    await task.destroy();
    closeSync(fd);
  }
}

async function run() {
  const pdf = await getDocumentProxy(new Uint8Array(workerData), { maxImageSize: 16_777_216 });
  if (pdf.numPages > 45) return { pages: [], pageCount: pdf.numPages, limited: true };
  const { text } = await extractText(pdf);
  return { pages: text.map(page => page.slice(0, 20_000)), pageCount: pdf.numPages };
}

const operation = workerData instanceof ArrayBuffer ? run() : readFilePages(workerData).then(pages => ({ pages }));
operation.then(result => parentPort?.postMessage(result)).catch(() => parentPort?.postMessage({ pages: [] }));
