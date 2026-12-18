/**
 * Core domain types for Narrate.
 *
 * A Book is the cleaned, structured result of processing a PDF. It is stored
 * whole in IndexedDB; lightweight `BookMeta` records power the library view.
 */

export type BlockKind = "heading" | "paragraph";

export interface Block {
  id: string;
  kind: BlockKind;
  text: string;
  /** 1-based page number where this block starts in the original PDF. */
  page: number;
}

export interface Chapter {
  id: string;
  title: string;
  blocks: Block[];
  /** Excluded chapters stay in the book (so the user can re-include them) but are not narrated. */
  included: boolean;
  /** Why the cleaner excluded this chapter by default, if it did. */
  excludedReason?: string;
  startPage: number;
}

export interface SkippedRange {
  from: number;
  to: number;
  reason: string;
}

export interface CleaningReport {
  pageNumbers: number;
  runningHeaders: number;
  footnotes: number;
  citations: number;
  superscripts: number;
  links: number;
  watermarks: number;
  tableRows: number;
  captions: number;
  fragments: number;
  hyphenationsJoined: number;
  twoColumnPages: number;
  skippedPages: SkippedRange[];
}

export type BookSource = "text" | "ocr";

export interface Book {
  id: string;
  title: string;
  author?: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  createdAt: number;
  updatedAt: number;
  chapters: Chapter[];
  report: CleaningReport;
  warnings: string[];
  source: BookSource;
}

export interface BookMeta {
  id: string;
  title: string;
  author?: string;
  fileName: string;
  pageCount: number;
  wordCount: number;
  chapterCount: number;
  createdAt: number;
  updatedAt: number;
  source: BookSource;
  /** True once a copy has been synced to the person's Claude account. */
  cloud?: boolean;
  /** iPhone app: imported from a .narratebook with every sentence already narrated in this voice. */
  prepared?: { voice: string; at: number };
}

/** A position in the narration, resilient to edits (blockId + sentence) with a fast-path index. */
export interface ReadingPosition {
  blockId: string;
  sentence: number;
  segment: number;
}

export interface BookProgress {
  position: ReadingPosition;
  /** 0–1 */
  percent: number;
  chapterTitle?: string;
  updatedAt: number;
}

export interface Bookmark {
  id: string;
  blockId: string;
  sentence: number;
  segment: number;
  excerpt: string;
  chapterTitle: string;
  createdAt: number;
}
