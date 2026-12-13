import type { Bundle } from "./documents.ts";
import type { HangulIssue } from "./hangul-text.ts";

export const isHangulFile = (name: string) => /\.hwp[x]?(?:$|[?#\s)])/i.test(name);

export const isStructuredFile = (name: string) => isHangulFile(name) || /\.(?:docx|xlsx)(?:$|[?#\s)])/i.test(name);

export type AttachmentResult = {
  name: string;
  state: "read" | "unsupported" | "limit" | "invalid-link" | "unavailable" | "not-pdf" | "no-text" | "fields-deferred" | "image-unreadable" | HangulIssue;
  partial?: boolean;
  pdfPageCount?: number;
  pagesRead?: number;
  scannedPages?: number;
  ocrPagesRead?: number;
};

export function pdfAttachmentResult(name: string, bundle: Bundle | null): AttachmentResult {
  if (!bundle) return { name, state: "unavailable" };
  if (bundle.pdfReadIssue === "limit") return { name, state: "limit", pdfPageCount: bundle.pdfPageCount, pagesRead: 0 };
  if (bundle.pdfReadIssue === "decode-failed") return { name, state: "unavailable" };
  const pages = new Set(bundle.passages.flatMap(passage => passage.page ?? []));
  if (!pages.size && bundle.pdfPageCount === undefined) return { name, state: "not-pdf" };
  const scannedPages = bundle.pdfScannedPages;
  const ocrPagesRead = scannedPages === undefined ? undefined : new Set(bundle.passages.flatMap(passage =>
    passage.extraction === "ocr" && passage.page ? [passage.page] : [],
  )).size;
  const coverage = pages.size > 0 && bundle.pdfPageCount !== undefined && pages.size < bundle.pdfPageCount;
  return { name, state: pages.size ? "read" : bundle.pdfFieldScanSkipped ? "fields-deferred" : "no-text", pdfPageCount: bundle.pdfPageCount, pagesRead: pages.size,
    ...(scannedPages !== undefined ? { scannedPages, ocrPagesRead, ...(coverage ? { partial: true } : {}) } : {}) };
}

export function hangulAttachmentResult(name: string, bundle: Bundle | null): AttachmentResult {
  if (!bundle) return { name, state: "unavailable" };
  if (bundle.passages.some(passage => passage.locator)) return { name, state: "read", partial: bundle.hangulReadIssue === "limit" || undefined };
  return { name, state: bundle.hangulReadIssue ?? "no-text" };
}
