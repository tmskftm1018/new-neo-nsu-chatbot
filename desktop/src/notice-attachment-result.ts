import type { Bundle } from "./documents.ts";

export type AttachmentResult = {
  name: string;
  state: "read" | "unsupported" | "limit" | "invalid-link" | "unavailable" | "not-pdf" | "no-text" | "image-unreadable";
  pdfPageCount?: number;
  pagesRead?: number;
};

export function pdfAttachmentResult(name: string, bundle: Bundle | null): AttachmentResult {
  if (!bundle) return { name, state: "unavailable" };
  if (bundle.pdfReadIssue === "limit") return { name, state: "limit", pdfPageCount: bundle.pdfPageCount, pagesRead: 0 };
  if (bundle.pdfReadIssue === "decode-failed") return { name, state: "unavailable" };
  const pages = new Set(bundle.passages.flatMap(passage => passage.page ?? []));
  if (!pages.size && bundle.pdfPageCount === undefined) return { name, state: "not-pdf" };
  return { name, state: pages.size ? "read" : "no-text", pdfPageCount: bundle.pdfPageCount, pagesRead: pages.size };
}
