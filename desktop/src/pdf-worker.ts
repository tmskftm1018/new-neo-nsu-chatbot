import { parentPort, workerData as threadData } from "node:worker_threads";
import { once } from "node:events";
import { closeSync, openSync, readSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { definePDFJSModule, getDocumentProxy, getResolvedPDFJS, extractText } from "unpdf";
import { recognizeAdmissionApplicationRows, recognizeAdmissionSelectionRows } from "./admission-schedule.ts";
import type { AdmissionDocumentRow, AdmissionOnlineRow, AdmissionSelectionRow, AdmissionTable } from "./admission-schedule.ts";
import type { PdfOcrField } from "./contracts.ts";
import { readPdfPageFields } from "./pdf-page-ocr.ts";
const workerData=parentPort?threadData:(await once(process,"message"))[0];

type PageRead = { page: number; text: string; ocr?: boolean; admissionOnlineRow?: AdmissionOnlineRow;
  admissionDocumentRow?: AdmissionDocumentRow; admissionSelectionRow?: AdmissionSelectionRow; pdfOcrField?: PdfOcrField };
type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>;
const pdfOptions = {
  cMapUrl: fileURLToPath(new URL("./renderer/pdf-assets/cmaps/", import.meta.url)).replaceAll("\\", "/"),
  cMapPacked:true,
  wasmUrl: fileURLToPath(new URL("./renderer/pdf-assets/wasm/", import.meta.url)).replaceAll("\\", "/"),
  maxImageSize: 16_777_216,
};

async function readScannedPages(pdf: PdfDocument, pageNumbers: number[], admissionTable?: AdmissionTable) {
  const rows: PageRead[] = [];
  if (!pageNumbers.length) return rows;
  try {
    const { createCanvas, DOMMatrix, ImageData, Path2D } = await import("@napi-rs/canvas");
    Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
    const { createWorker } = await import("tesseract.js");
    const ocr = await createWorker(["kor", "eng"], 1, {
      cacheMethod: "none", langPath: fileURLToPath(new URL("./renderer/ocr/", import.meta.url)),
      errorHandler: error => { throw error; },
    });
    const deadline = Date.now() + 13_000;
    try {
      for (const page of pageNumbers) {
        if (Date.now() >= deadline) break;
        const proxy = await pdf.getPage(page);
        try {
          const base = proxy.getViewport({ scale: 1 });
          const maxSide = page === admissionTable?.page ? 2200 : 2300;
          const viewport = proxy.getViewport({ scale: Math.min(3, maxSide / Math.max(base.width, base.height)) });
          const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
          const context = canvas.getContext("2d");
          await proxy.render({
            canvas: canvas as unknown as HTMLCanvasElement,
            canvasContext: context as unknown as CanvasRenderingContext2D,
            viewport,
          }).promise;
          const image = canvas.toBuffer("image/png");
          if (page === admissionTable?.page) {
            const pixelsAt = (top: number, height: number) => context.getImageData(0, top, canvas.width, height).data;
            if (admissionTable.kind === "first-selection") {
              const records = await recognizeAdmissionSelectionRows(ocr, image, canvas.width, canvas.height, pixelsAt);
              rows.push(...records.map(row => ({ page, text: row.quote, ocr: true, admissionSelectionRow: row })));
            } else {
              const { online, documents } = await recognizeAdmissionApplicationRows(ocr, image, canvas.width, canvas.height, pixelsAt);
              if (online) rows.push({ page, text: online.quote, ocr: true, admissionOnlineRow: online });
              rows.push(...documents.map(row => ({ page, text: row.quote, ocr: true, admissionDocumentRow: row })));
            }
            continue;
          }
          let fields = await readPdfPageFields(ocr, image, canvas.width, canvas.height);
          const longestSide = Math.max(canvas.width, canvas.height);
          if (!fields.some(field => field.role !== "eligibility") && longestSide > 1300 && Date.now() < deadline) {
            // A smaller raster can separate text from the gradients and decorations in posters.
            const scale = 1300 / longestSide;
            const smaller = createCanvas(Math.ceil(canvas.width * scale), Math.ceil(canvas.height * scale));
            smaller.getContext("2d").drawImage(canvas, 0, 0, smaller.width, smaller.height);
            const alternate = await readPdfPageFields(ocr, smaller.toBuffer("image/png"), smaller.width, smaller.height);
            fields = fields.length ? [...fields, ...alternate.filter(field => field.role !== "eligibility")] : alternate;
          }
          rows.push(...fields.map(field => ({ page, text: field.label + " " + field.value, ocr: true, pdfOcrField: field })));
        } catch { /* A page may be unreadable even when another page provides a checked row. */ }
        finally { proxy.cleanup(); }
      }
    } finally { await ocr.terminate(); }
  } catch { /* Preserve text and the official PDF link when OCR is unavailable. */ }
  return rows;
}

async function readFilePages(input: { file: string; length: number; pages: number[]; admissionTable?: AdmissionTable }) {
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
    disableStream: true, disableAutoFetch: true, ...pdfOptions,
  });
  try {
    const pdf = await task.promise;
    const pages: PageRead[] = [];
    const imageOnly: number[] = [];
    for (const page of input.pages.filter(number => number <= pdf.numPages)) {
      if (page === input.admissionTable?.page) { imageOnly.push(page); continue; }
      const proxy = await pdf.getPage(page);
      const content = await proxy.getTextContent();
      const text = content.items.flatMap(item => "str" in item ? [item.str] : []).join(" ").trim();
      if (text) pages.push({ page, text: text.slice(0, 20_000) });
      else if (imageOnly.length < 2) imageOnly.push(page);
      proxy.cleanup();
    }
    pages.push(...await readScannedPages(pdf, imageOnly, input.admissionTable));
    return pages;
  } finally {
    await task.destroy();
    closeSync(fd);
  }
}

async function run() {
  const pdf = await getDocumentProxy(new Uint8Array(workerData.textOnly ?? workerData), pdfOptions);
  try {
    if (pdf.numPages > 45) return { pages: [], pageCount: pdf.numPages, limited: true };
    const { text } = await extractText(pdf);
    const pages = text.flatMap((text, index): PageRead[] => text.trim() ? [{ page: index + 1, text: text.slice(0, 20_000) }] : []);
    const imageOnly = text.flatMap((text, index) => text.trim() ? [] : [index + 1]);
    // Generic scan OCR only extracts dates and eligibility, never how-to text.
    if (!workerData.textOnly) pages.push(...await readScannedPages(pdf, imageOnly.slice(0, 2)));
    return { pages: pages.sort((a, b) => a.page - b.page), pageCount: pdf.numPages, scannedPages: imageOnly.length };
  } finally { await pdf.loadingTask.destroy(); }
}

try {
  await definePDFJSModule(() => import("pdfjs-dist/legacy/build/pdf.mjs"));
} catch { /* Text extraction can still use the bundled PDF.js build. */ }
const operation = workerData instanceof ArrayBuffer || workerData.textOnly instanceof ArrayBuffer ? run() : readFilePages(workerData).then(pages => ({ pages }));
const output=await operation.catch(()=>({pages:[]}));
if(parentPort)parentPort.postMessage(output);
else process.send?.(output);
