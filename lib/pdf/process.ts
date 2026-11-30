"use client";

import type { Book } from "@/types/book";
import { cleanDocument } from "./clean";
import { extractAllPages, type PdfDocumentLike } from "./extract";
import type { ProgressUpdate, RawPage } from "./types";

/**
 * Browser entry point: File → Book.
 *
 * pdf.js is imported lazily (it touches DOM globals at import time and is
 * large), and its parser runs in a Web Worker served from /public so the UI
 * stays responsive while a long book is parsed.
 */

export class ScannedPdfError extends Error {
  constructor(
    public readonly pageCount: number,
    public readonly title: string,
  ) {
    super("This PDF has no selectable text layer.");
    this.name = "ScannedPdfError";
  }
}

type PdfJs = typeof import("pdfjs-dist");

/** Static assets resolve relative to the page, so the app works at any path (local server or hosted page). */
export function assetUrl(path: string): string {
  return new URL(path, document.baseURI.split("#")[0]).href;
}
let pdfjsPromise: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = assetUrl("pdf.worker.min.js");
      return mod;
    });
  }
  return pdfjsPromise;
}

export function createBookId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `bk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface ProcessOptions {
  onProgress?: (update: ProgressUpdate) => void;
  signal?: AbortSignal;
  /** Run OCR instead of reading the text layer (for scanned PDFs). */
  ocr?: boolean;
}

const MAX_FILE_BYTES = 600 * 1024 * 1024;

export async function processPdf(file: File, options: ProcessOptions = {}): Promise<Book> {
  const { onProgress, signal } = options;
  if (file.size > MAX_FILE_BYTES) throw new Error("This file is larger than 600 MB, which is more than a browser can parse reliably.");
  if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    throw new Error("That file isn't a PDF. Choose a file ending in .pdf.");
  }

  onProgress?.({ phase: "reading", progress: 0.01, message: "Opening file" });
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");

  let doc: Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;
  try {
    doc = await pdfjs.getDocument({
      data,
      disableFontFace: true,
      standardFontDataUrl: assetUrl("pdfjs/standard_fonts/"),
      cMapUrl: assetUrl("pdfjs/cmaps/"),
      cMapPacked: true,
    }).promise;
  } catch (err) {
    const name = (err as { name?: string })?.name;
    if (name === "PasswordException") throw new Error("This PDF is password-protected. Remove the password and try again.");
    if (name === "InvalidPDFException") throw new Error("This file is damaged or isn't a valid PDF.");
    throw err;
  }

  try {
    const meta = (await doc.getMetadata().catch(() => null)) as { info?: Record<string, unknown> } | null;
    const info = meta?.info ?? {};
    const metadataTitle = typeof info.Title === "string" ? info.Title : undefined;
    const metadataAuthor = typeof info.Author === "string" ? info.Author : undefined;

    let pages: RawPage[];
    if (options.ocr) {
      const { ocrDocument } = await import("./ocr");
      pages = await ocrDocument(doc, { onProgress, signal });
    } else {
      pages = await extractAllPages(
        doc as unknown as PdfDocumentLike,
        (n, total) =>
          onProgress?.({
            phase: "extracting",
            progress: 0.02 + (n / total) * 0.78,
            page: n,
            pageCount: total,
            message: `Reading page ${n} of ${total}`,
          }),
        signal,
      );
    }

    onProgress?.({ phase: "cleaning", progress: 0.82, message: "Removing page furniture and citations" });
    // Yield so the progress update paints before the synchronous cleaning pass.
    await new Promise((r) => setTimeout(r, 30));

    const result = cleanDocument(pages, {
      fileName: file.name,
      metadataTitle,
      metadataAuthor,
      onProgress: (f) => onProgress?.({ phase: "cleaning", progress: 0.82 + f * 0.15 }),
    });

    if (result.scanned && !options.ocr) throw new ScannedPdfError(doc.numPages, result.title);

    const now = Date.now();
    return {
      id: createBookId(),
      title: result.title,
      author: result.author,
      fileName: file.name,
      fileSize: file.size,
      pageCount: doc.numPages,
      createdAt: now,
      updatedAt: now,
      chapters: result.chapters,
      report: result.report,
      warnings: options.ocr
        ? ["Text was recognised with OCR, so expect some misread words. Review it before listening.", ...result.warnings.filter((w) => !/scanned/i.test(w))]
        : result.warnings,
      source: options.ocr ? "ocr" : "text",
    };
  } finally {
    void doc.destroy();
  }
}
