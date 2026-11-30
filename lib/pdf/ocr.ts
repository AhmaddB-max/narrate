"use client";

import type { ProgressUpdate, RawItem, RawPage } from "./types";

/**
 * OCR fallback for scanned PDFs.
 *
 * Each page is rendered to a canvas with pdf.js, recognised with Tesseract
 * (WebAssembly, runs in a worker), and converted back into positioned word
 * items. Those items then flow through the *same* cleaning pipeline as a
 * native text layer, so headers, page numbers and footnotes are still removed.
 *
 * Limitations: English only by default; the recognition engine loads from a
 * CDN on first use (English language data ships with the app); roughly
 * 2–6 s per page.
 */

interface PdfPageForRender {
  view: number[];
  getViewport(opts: { scale: number }): { width: number; height: number };
  render(opts: { canvasContext: CanvasRenderingContext2D; viewport: unknown; canvas?: HTMLCanvasElement }): {
    promise: Promise<void>;
  };
  cleanup(): void;
}
interface PdfDocForRender {
  numPages: number;
  getPage(n: number): Promise<unknown>;
}

const SCALE = 2;

export async function ocrDocument(
  doc: PdfDocForRender,
  { onProgress, signal, lang = "eng" }: { onProgress?: (u: ProgressUpdate) => void; signal?: AbortSignal; lang?: string },
): Promise<RawPage[]> {
  onProgress?.({ phase: "ocr", progress: 0.03, message: "Loading text recognition" });
  const { createWorker } = await import("tesseract.js");
  // Language data ships with the app (public/tessdata) so OCR works where other hosts are blocked.
  const langPath = new URL("tessdata", document.baseURI.split("#")[0]).href;
  const worker = await createWorker(lang, 1, { langPath, gzip: true });
  const pages: RawPage[] = [];
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is unavailable in this browser.");

  try {
    for (let n = 1; n <= doc.numPages; n++) {
      if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
      onProgress?.({
        phase: "ocr",
        progress: 0.05 + ((n - 1) / doc.numPages) * 0.75,
        page: n,
        pageCount: doc.numPages,
        message: `Recognising page ${n} of ${doc.numPages}`,
      });

      const page = (await doc.getPage(n)) as PdfPageForRender;
      const viewport = page.getViewport({ scale: SCALE });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;

      const { data } = await worker.recognize(canvas, {}, { blocks: true });
      const items: RawItem[] = [];
      for (const block of data.blocks ?? []) {
        for (const para of block.paragraphs) {
          for (const line of para.lines) {
            const lineHeight = (line.bbox.y1 - line.bbox.y0) / SCALE;
            const size = Math.max(4, lineHeight * 0.78);
            for (const word of line.words) {
              if (!word.text.trim() || word.confidence < 25) continue;
              items.push({
                str: word.text,
                x: word.bbox.x0 / SCALE,
                y: word.bbox.y1 / SCALE,
                width: (word.bbox.x1 - word.bbox.x0) / SCALE,
                size,
                fontName: "ocr",
              });
            }
          }
        }
      }
      const base = page.getViewport({ scale: 1 });
      pages.push({ pageNumber: n, width: base.width, height: base.height, items, rotatedItems: 0 });
      page.cleanup();
    }
  } finally {
    await worker.terminate();
  }
  return pages;
}
