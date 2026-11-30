/**
 * Intermediate types for the PDF → narrative pipeline.
 *
 *   pdf.js text items ──► RawPage (items in top-down coordinates)
 *                     ──► Line[] (items grouped by baseline, column-aware)
 *                     ──► cleaned lines (headers, footers, footnotes… removed)
 *                     ──► Blocks + Chapters (paragraphs reconstructed)
 *
 * Everything after RawPage is pure and runs identically in the browser and in
 * Node (see scripts/test-pipeline.ts), which keeps the heuristics testable.
 */

export interface RawItem {
  str: string;
  /** Left edge, in PDF points. */
  x: number;
  /** Baseline, measured from the TOP of the page (larger = lower on the page). */
  y: number;
  width: number;
  /** Approximate font size in points. */
  size: number;
  fontName: string;
}

export interface RawPage {
  /** 1-based. */
  pageNumber: number;
  width: number;
  height: number;
  items: RawItem[];
  /** Items dropped at extraction because they were rotated (typically watermarks / margin stamps). */
  rotatedItems: number;
}

export interface Line {
  text: string;
  x: number;
  xEnd: number;
  y: number;
  size: number;
  fontName: string;
  page: number;
  /** 0 = single column / left column, 1 = right column. */
  column: 0 | 1;
  /** True when the line looked like a table row (several wide gaps). */
  tabular: boolean;
}

export type ProgressPhase = "reading" | "extracting" | "ocr" | "cleaning" | "saving";

export interface ProgressUpdate {
  phase: ProgressPhase;
  /** 0–1 overall progress. */
  progress: number;
  page?: number;
  pageCount?: number;
  message?: string;
}
