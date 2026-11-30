import type { RawItem, RawPage } from "./types";

/**
 * Minimal structural types for the parts of pdf.js we use. Declaring them here
 * keeps this module free of a hard pdf.js import, so the same code runs with
 * the browser build (lib/pdf/process.ts) and the Node legacy build (tests).
 */
interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
}
interface PdfPageProxy {
  view: number[];
  getTextContent(): Promise<{ items: Array<PdfTextItem | { type: string }> }>;
  cleanup(): void;
}
export interface PdfDocumentLike {
  numPages: number;
  getPage(n: number): Promise<PdfPageProxy>;
}

/** Convert one pdf.js page into a RawPage with top-down coordinates. */
export async function extractPage(doc: PdfDocumentLike, pageNumber: number): Promise<RawPage> {
  const page = await doc.getPage(pageNumber);
  const [x0, y0, x1, y1] = page.view;
  const width = x1 - x0;
  const height = y1 - y0;
  const content = await page.getTextContent();
  const items: RawItem[] = [];
  let rotatedItems = 0;

  for (const raw of content.items) {
    if (!("str" in raw)) continue; // marked-content markers
    const it = raw as PdfTextItem;
    if (!it.str) continue;
    const [a, b, c, d, e, f] = it.transform;
    // Text that isn't horizontal is almost always a watermark, margin stamp or rotated figure label.
    if (Math.abs(b) > 0.01 * Math.abs(a || 1) || Math.abs(c) > 0.01 * Math.abs(d || 1) || a < 0) {
      if (it.str.trim()) rotatedItems++;
      continue;
    }
    const size = Math.abs(d) || Math.abs(a) || it.height || 10;
    items.push({
      str: it.str,
      x: e - x0,
      y: height - (f - y0),
      width: it.width,
      size,
      fontName: it.fontName,
    });
  }
  page.cleanup();
  return { pageNumber, width, height, items, rotatedItems };
}

export async function extractAllPages(
  doc: PdfDocumentLike,
  onPage?: (pageNumber: number, total: number) => void,
  signal?: AbortSignal,
): Promise<RawPage[]> {
  const pages: RawPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    if (signal?.aborted) throw new DOMException("Processing was cancelled", "AbortError");
    pages.push(await extractPage(doc, n));
    onPage?.(n, doc.numPages);
  }
  return pages;
}
