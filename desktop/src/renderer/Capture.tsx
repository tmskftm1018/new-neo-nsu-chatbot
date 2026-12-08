import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";

type Point = { x: number; y: number };
type Area = Point & { width: number; height: number };

export function Capture({ file, close, confirm }: { file: File; close: () => void; confirm: (text: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement | null>(null);
  const anchor = useRef<Point | null>(null);
  const [ready, setReady] = useState(false);
  const [area, setArea] = useState<Area>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const source = URL.createObjectURL(file);
    const picture = new Image();
    picture.onload = () => {
      if (!canvas.current) return;
      const ratio = Math.min(1, 2200 / Math.max(picture.width, picture.height));
      canvas.current.width = Math.round(picture.width * ratio);
      canvas.current.height = Math.round(picture.height * ratio);
      image.current = picture;
      setReady(true);
    };
    picture.onerror = () => setMessage("캡처 이미지를 열 수 없어요.");
    picture.src = source;
    return () => { picture.onload = null; picture.onerror = null; URL.revokeObjectURL(source); };
  }, [file]);

  useEffect(() => {
    const view = canvas.current;
    const context = view?.getContext("2d");
    if (!view || !context || !image.current) return;
    context.drawImage(image.current, 0, 0, view.width, view.height);
    if (!area) return;
    context.strokeStyle = "#036b57";
    context.lineWidth = Math.max(2, view.width / 190);
    context.strokeRect(area.x, area.y, area.width, area.height);
  }, [area, ready]);

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const view = event.currentTarget;
    const bounds = view.getBoundingClientRect();
    const clamp = (position: number, maximum: number) => Math.min(maximum, Math.max(0, Math.round(position)));
    return { x: clamp((event.clientX - bounds.left) * view.width / bounds.width, view.width), y: clamp((event.clientY - bounds.top) * view.height / bounds.height, view.height) };
  }

  function resize(event: PointerEvent<HTMLCanvasElement>) {
    if (!anchor.current || busy) return;
    const { x, y } = point(event);
    setArea({ x: Math.min(x, anchor.current.x), y: Math.min(y, anchor.current.y), width: Math.abs(x - anchor.current.x), height: Math.abs(y - anchor.current.y) });
  }

  async function read() {
    const picture = canvas.current;
    if (!image.current || !picture || busy) return;
    const selected = area && area.width > 8 && area.height > 8 ? area : { x: 0, y: 0, width: picture.width, height: picture.height };
    const clean = document.createElement("canvas");
    clean.width = selected.width;
    clean.height = selected.height;
    const source = image.current;
    const sx = source.width / picture.width;
    const sy = source.height / picture.height;
    clean.getContext("2d")?.drawImage(source, selected.x * sx, selected.y * sy, selected.width * sx, selected.height * sy, 0, 0, clean.width, clean.height);
    setBusy(true);
    setMessage("PC에서 글자를 읽고 있어요…");
    let worker: Awaited<ReturnType<typeof import("tesseract.js")["createWorker"]>> | undefined;
    try {
      const { createWorker } = await import("tesseract.js");
      const asset = (name: string) => new URL(`/ocr/${name}`, location.href).href;
      worker = await createWorker(["kor", "eng"], 1, { workerPath: asset("worker.js"), corePath: asset("tesseract-core-lstm.wasm.js"), langPath: asset(""), workerBlobURL: false, cacheMethod: "none" });
      const { data } = await worker.recognize(clean);
      if (!data.text.trim()) throw new Error("empty OCR");
      confirm(data.text.trim().slice(0, 12_000));
    } catch { setMessage("글자를 읽지 못했어요. 선명한 영역을 선택하거나 문구를 붙여넣어 주세요."); }
    finally { await worker?.terminate(); setBusy(false); }
  }

  return <div className="overlay"><section className="dialog capture" role="dialog" aria-modal="true" aria-labelledby="capture-heading">
    <h2 id="capture-heading">카톡 캡처에서 문구 읽기</h2>
    <p>글자가 있는 영역을 드래그하세요. 선택하지 않으면 전체를 읽습니다.</p>
    <div className="canvas-box"><canvas aria-label="OCR 영역 선택" ref={canvas} onPointerDown={event => {
      if (busy || !ready) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      anchor.current = point(event);
      setArea(undefined);
    }} onPointerMove={resize} onPointerUp={event => { resize(event); anchor.current = null; }} onPointerCancel={() => { anchor.current = null; }} /></div>
    {message && <p role="status">{message}</p>}
    <div className="actions"><button onClick={close} disabled={busy}>닫기</button><button className="primary" onClick={() => void read()} disabled={!ready || busy}>글자 읽기</button></div>
  </section></div>;
}
