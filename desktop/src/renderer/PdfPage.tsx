import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

export type Preview = { title: string; page: number; file?: File; url?: string; publisherUrl?: string };

export function PdfPage({ source, close, open }: { source: Preview; close: () => void; open: (url: string) => void }) {
  const [page, setPage] = useState(source.page);
  const [total, setTotal] = useState(0);
  const [message, setMessage] = useState("PDF를 열고 있어요…");
  const canvas = useRef<HTMLCanvasElement>(null);
  const bytes = useRef<Uint8Array<ArrayBuffer> | undefined>(undefined);

  useEffect(() => {
    let current = true;
    let loader: PDFDocumentLoadingTask | undefined;
    let task: RenderTask | undefined;
    async function display() {
      try {
        setMessage("PDF를 열고 있어요…");
        if (!bytes.current) {
          if (source.file) bytes.current = new Uint8Array(await source.file.arrayBuffer());
          else if (source.url) {
            const response = await window.contextLens.pdf(source.url, source.page);
            if (!response.ok) throw new Error(response.message);
            bytes.current = Uint8Array.from(response.value);
          }
        }
        if (!current || !bytes.current) return;
        const { GlobalWorkerOptions, getDocument } = await import("pdfjs-dist");
        if (!current) return;
        GlobalWorkerOptions.workerSrc = new URL(workerUrl, location.href).href;
        const asset = (name: string) => new URL(`/pdf-assets/${name}/`, location.href).href;
        loader = getDocument({ data: bytes.current.slice(), cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), maxImageSize: 9_000_000 });
        const document = await loader.promise;
        if (!current) return;
        if (page < 1 || page > document.numPages) throw new Error("현재 첨부 문서에서 이 쪽을 찾을 수 없어요.");
        setTotal(document.numPages);
        const pdfPage = await document.getPage(page);
        const surface = canvas.current;
        if (!current || !surface) return;
        const original = pdfPage.getViewport({ scale: 1 });
        const viewport = pdfPage.getViewport({ scale: Math.min(1.7, 1250 / Math.max(original.width, original.height)) });
        surface.width = Math.ceil(viewport.width);
        surface.height = Math.ceil(viewport.height);
        task = pdfPage.render({ canvas: surface, viewport });
        await task.promise;
        if (current) setMessage("");
      } catch (error) {
        if (current) setMessage(error instanceof Error && /[가-힣]/.test(error.message) ? error.message : "이 PDF 쪽을 표시할 수 없어요.");
      }
    }
    void display();
    return () => { current = false; task?.cancel(); void loader?.destroy().catch(() => undefined); };
  }, [page, source]);

  return <div className="overlay"><section className="dialog pdf-preview" role="dialog" aria-modal="true" aria-labelledby="pdf-heading">
    <h2 id="pdf-heading">{source.title}</h2>
    <div className="pdf-controls"><p>{page}쪽{total ? ` / ${total}쪽` : ""}</p>
      <div className="inline-actions"><button onClick={() => setPage(page - 1)} disabled={page <= 1 || Boolean(message)}>이전 쪽</button><button onClick={() => setPage(page + 1)} disabled={page >= total || Boolean(message)}>다음 쪽</button></div>
    </div>
    {message && <p role="status" className="muted">{message}</p>}
    <div className="pdf-sheet" hidden={Boolean(message)}><canvas aria-label="PDF 페이지" ref={canvas} /></div>
    <div className="actions">
      {source.publisherUrl && <button onClick={() => open(source.publisherUrl!)}>공식 게시글<span className="desktop-only-arrow" aria-hidden="true"> ↗</span></button>}
      <button className="primary" onClick={close}>닫기</button>
    </div>
  </section></div>;
}
