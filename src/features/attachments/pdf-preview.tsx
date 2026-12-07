"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";

export function PdfPreview({ bytes, name }: { bytes: ArrayBuffer; name: string }) {
  const [pageNumber, setPageNumber] = useState(1);
  const [view, setView] = useState({ pages: 1, ready: false, error: false });
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    let loading: PDFDocumentLoadingTask | undefined;
    let rendering: RenderTask | undefined;
    const target = canvas.current;
    async function draw() {
      const lib = await import("pdfjs-dist");
      if (cancelled || !target) return;
      lib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
      loading = lib.getDocument({ data: new Uint8Array(bytes.slice(0)), enableXfa: false, disableFontFace: true,
        useWasm: false, disableWorkerRendering: true, stopAtErrors: true, maxImageSize: 12_000_000 });
      const document = await loading.promise;
      if (cancelled) return;
      const page = await document.getPage(pageNumber);
      if (cancelled) return;
      const normal = page.getViewport({ scale: 1 });
      if (normal.width <= 0 || normal.height <= 0) throw new Error("Invalid PDF page");
      const viewport = page.getViewport({ scale: Math.min(1.5, 1100 / normal.width, 1600 / normal.height) });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      rendering = page.render({ canvas: target, viewport, annotationMode: lib.AnnotationMode.DISABLE });
      await rendering.promise;
      if (!cancelled) setView({ pages: document.numPages, ready: true, error: false });
    }
    void draw().catch(() => { if (!cancelled) setView({ pages: 1, ready: false, error: true }); });
    return () => {
      cancelled = true;
      rendering?.cancel();
      void loading?.destroy().catch(() => undefined);
    };
  }, [bytes, pageNumber]);

  function changePage(next: number) {
    setView(previous => ({ ...previous, ready: false }));
    setPageNumber(next);
  }

  return <div className="attachment-preview">
    {view.error ? <p role="alert">无法预览这个 PDF，可以选择下载。</p> :
      !view.ready && <p role="status">正在渲染 PDF…</p>}
    <canvas ref={canvas} hidden={!view.ready} aria-label={`${name} · 第 ${pageNumber} 页`}/>
    {view.pages > 1 && <div className="attachment-actions">
      <button type="button" className="text-button" disabled={pageNumber === 1 || !view.ready} onClick={() => changePage(pageNumber - 1)}>上一页</button>
      <span>{pageNumber} / {view.pages}</span>
      <button type="button" className="text-button" disabled={pageNumber === view.pages || !view.ready} onClick={() => changePage(pageNumber + 1)}>下一页</button>
    </div>}
  </div>;
}
