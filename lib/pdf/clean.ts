import type { Block, Chapter, CleaningReport, SkippedRange } from "@/types/book";
import { countWords } from "../text/sentences";
import { cleanInline, normalizeUnicode, tidy, type InlineCounts } from "./inline";
import { buildLines, dominantSize } from "./lines";
import type { Line, RawPage } from "./types";

/**
 * The cleaning pipeline: positioned lines in, narratable chapters out.
 *
 * Every heuristic here is about one question — "would a professional narrator
 * read this aloud?" — answered from layout evidence pdf.js gives us: font size,
 * position on the page, repetition across pages, and typographic patterns.
 *
 * Stages (in order):
 *   1. Lines        – group items into lines, drop superscripts, detect columns
 *   2. Scan check   – bail out early if the PDF has no real text layer
 *   3. Margins      – running headers/footers, page numbers, watermarks
 *   4. Page notes   – footnotes, figure/table captions, table rows
 *   5. Page roles   – contents, copyright, index, title/dedication pages
 *   6. Blocks       – headings + paragraphs (de-hyphenation, indents, gaps)
 *   7. Chapters     – group blocks; exclude back matter (references, index…)
 */

export interface CleanOptions {
  fileName: string;
  metadataTitle?: string;
  metadataAuthor?: string;
  onProgress?: (fraction: number) => void;
}

export interface CleanResult {
  title: string;
  author?: string;
  chapters: Chapter[];
  report: CleaningReport;
  warnings: string[];
  /** True when the PDF appears to be image-only (needs OCR). */
  scanned: boolean;
}

// ── Patterns ────────────────────────────────────────────────────────────────

const PAGE_NUMBER =
  /^(?:[-–—~•·|\s]*)(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:of|\/)\s*\d{1,4})?(?:[-–—~•·|\s]*)$/i;
const TERMINAL = /[.!?…]["”’)\]]*$/;
const FOOTNOTE_START = /^(?:\d{1,3}|[*†‡§¶]{1,3}|\[\d{1,3}\]|\(\d{1,3}\))\s*\S/;
const CAPTION =
  /^(?:fig(?:ure)?|table|tab|plate|chart|exhibit|map|illustration|diagram|graph|photo)\.?\s*[\dIVXivx]+[a-z]?(?:[.:)\s]|$)|^source:/i;
const CONTENTS_TITLE = /^(?:table\s+of\s+)?contents$/i;
const TOC_LINE = /(?:\.{2,}|…|\s)\s*[\divxlc]{1,4}$/i;
const INDEX_LINE =
  /[\p{L})][,:]?\s+\d{1,4}(?:\s*[-–]\s*\d{1,4})?(?:\s*,\s*\d{1,4}(?:\s*[-–]\s*\d{1,4})?)*\.?$|^see(?: also)?\s/u;
const COPYRIGHT_MARKERS = [
  /©|\(c\)\s*\d{4}/i,
  /copyright/i,
  /all rights reserved/i,
  /\bisbn\b/i,
  /library of congress/i,
  /printed in/i,
  /first (?:published|edition)/i,
  /cataloging|cataloguing/i,
  /no part of this (?:publication|book)/i,
  /\bpublished by\b/i,
];
const CHAPTER_WORD =
  /^(?:chapter|part|book|section|prologue|epilogue|introduction|preface|foreword|afterword|conclusion|appendix|interlude|lecture|lesson)\b/i;
const SECTION_WORD =
  /^(?:abstract|summary|introduction|background|methods?|methodology|materials and methods|results|findings|discussion|conclusions?|references|bibliography|notes|endnotes|index|glossary|acknowledge?ments|appendix)\b/i;
const CHAPTER_LEVEL_WORD = /^(?:chapter|part|book|prologue|epilogue|lecture)\b/i;
const LABEL_ONLY = /^(?:(?:chapter|part|book|lecture)\s+)?(?:\d{1,3}|[ivxlcdm]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty[\w-]*|thirty[\w-]*)\.?$/i;
const NUMBERED_HEADING = /^\d{1,2}(?:\.\d{1,2}){0,3}\.?\s+\p{Lu}/u;
const BACK_MATTER =
  /^(?:references|bibliography|select(?:ed)? bibliography|works cited|literature cited|sources|notes|endnotes|notes and sources|index|general index|subject index|name index|glossary|acknowledge?ments|about the authors?|further reading|suggested reading|permissions|credits|also by .*|copyright|contents|table of contents|list of (?:figures|tables|illustrations)|abbreviations)$/i;
const APPENDIX = /^appendi(?:x|ces)\b/i;
const REFERENCE_LIKE =
  /^(?:\[\d+\]\s*|\d{1,3}\.\s*)?\p{Lu}[\p{L}'’\-]+,\s*(?:\p{Lu}\.|\p{Lu}[\p{L}]+).{0,240}?(?:\(?(?:1[5-9]|20)\d\d[a-z]?\)?)/u;
const HYPHEN_KEEP = /(?:^|\s)(?:self|well|non|co|ex|cross|half|long|high|low|all|anti|pre|post|semi|multi|over|under|inter|intra|so|re)[-\u2010\u2011]$/i;

/**
 * How a line continues from the previous one. A word broken at the end of a
 * line is joined back ("coun-" + "try" → "country"), whichever hyphen the PDF
 * used: "-", the Unicode hyphens U+2010/U+2011, or a soft hyphen (U+00AD, which
 * is always a line-break hyphen). Joining with a space instead left "coun try",
 * which every voice reads as two words ("cown try").
 */
export function joinAcrossLine(prevText: string, next: string): "dehyphenate" | "space" | "none" {
  if (/\p{L}\u00AD$/u.test(prevText) && /^\p{L}/u.test(next)) return "dehyphenate";
  if (/\p{L}[-\u2010\u2011]$/u.test(prevText) && /^\p{Ll}/u.test(next) && !HYPHEN_KEEP.test(prevText)) return "dehyphenate";
  if (/[—–\-\u2010\u2011]$/.test(prevText)) return "none";
  return "space";
}

// ── Small helpers ───────────────────────────────────────────────────────────

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
}

function mode(values: number[]): number {
  const counts = new Map<number, number>();
  let best = values[0] ?? 0;
  let bestCount = 0;
  for (const v of values) {
    const c = (counts.get(v) ?? 0) + 1;
    counts.set(v, c);
    if (c > bestCount || (c === bestCount && v < best)) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

function signature(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/\b[ivxlcdm]{1,7}\b/g, "#")
    .replace(/[^\p{L}#]+/gu, " ")
    .trim();
}

function isAllCaps(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 3) return false;
  const upper = letters.replace(/[^\p{Lu}]/gu, "").length;
  return upper / letters.length >= 0.85;
}

/** Title Case Chapter Labels read better than SHOUTED ones when narrated. */
function softenCaps(text: string): string {
  if (!isAllCaps(text)) return text;
  const small = new Set(["a", "an", "the", "and", "or", "of", "in", "on", "to", "for", "at", "by", "with"]);
  return text
    .toLowerCase()
    .split(/(\s+)/)
    .map((w, i) => {
      if (/^\s+$/.test(w)) return w;
      if (/^[ivxlcdm]+\.?$/.test(w)) return w.toUpperCase();
      if (i > 0 && small.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join("");
}

function addSkipped(list: SkippedRange[], page: number, reason: string) {
  const last = list[list.length - 1];
  if (last && last.reason === reason && last.to === page - 1) last.to = page;
  else list.push({ from: page, to: page, reason });
}

function emptyReport(): CleaningReport {
  return {
    pageNumbers: 0,
    runningHeaders: 0,
    footnotes: 0,
    citations: 0,
    superscripts: 0,
    links: 0,
    watermarks: 0,
    tableRows: 0,
    captions: 0,
    fragments: 0,
    hyphenationsJoined: 0,
    twoColumnPages: 0,
    skippedPages: [],
  };
}

function prettifyFileName(name: string): string {
  return name
    .replace(/\.pdf$/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s*-\s*/g, " – ")
    .replace(/\s+/g, " ")
    .trim();
}

function isUsableMetadata(value: string | undefined): value is string {
  if (!value) return false;
  const v = value.trim();
  if (v.length < 3 || v.length > 200) return false;
  if (/^(?:untitled|microsoft word|document\s*\d*|book\s*\d*|layout\s*\d*|unknown|administrator|user|owner|author|anonymous)\b/i.test(v))
    return false;
  if (/\.(?:docx?|pdf|indd|tex|qxd|rtf|odt)$/i.test(v)) return false;
  if (/^[\d\s_\-.]+$/.test(v)) return false;
  return true;
}

// ── Main entry ──────────────────────────────────────────────────────────────

interface PageLines {
  page: RawPage;
  lines: Line[];
}

export function cleanDocument(pages: RawPage[], options: CleanOptions): CleanResult {
  const report = emptyReport();
  const warnings: string[] = [];
  const progress = (f: number) => options.onProgress?.(Math.min(1, Math.max(0, f)));

  // ── 1. Lines ──────────────────────────────────────────────────────────────
  const bodySize = dominantSize(pages.flatMap((p) => p.items));
  const pageLines: PageLines[] = pages.map((page, i) => {
    const res = buildLines(page, bodySize);
    report.superscripts += res.superscriptsRemoved;
    if (res.twoColumn) report.twoColumnPages++;
    if (page.rotatedItems > 0) report.watermarks++;
    if (i % 20 === 0) progress((i / pages.length) * 0.5);
    return { page, lines: res.lines };
  });

  // ── 2. Scanned / image-only detection ─────────────────────────────────────
  const charCounts = pageLines.map((pl) => pl.lines.reduce((n, l) => n + l.text.length, 0));
  const emptyPages = charCounts.filter((c) => c < 25).length;
  const scanned = pages.length > 0 && emptyPages / pages.length >= 0.6;
  if (scanned) {
    return {
      title: fallbackTitle(pageLines, bodySize, options),
      author: isUsableMetadata(options.metadataAuthor) ? options.metadataAuthor.trim() : undefined,
      chapters: [],
      report,
      warnings: ["This PDF has little or no selectable text. It's probably a scanned book."],
      scanned: true,
    };
  }
  if (emptyPages > 0) {
    warnings.push(
      `${emptyPages} page${emptyPages === 1 ? "" : "s"} had no selectable text (images or scans) and ${emptyPages === 1 ? "was" : "were"} skipped.`,
    );
  }

  const title = fallbackTitle(pageLines, bodySize, options);
  const author = isUsableMetadata(options.metadataAuthor) ? options.metadataAuthor.trim() : undefined;

  // The font used for most body text; headings often use a different (bold) face.
  const fontCounts = new Map<string, number>();
  for (const { lines } of pageLines)
    for (const l of lines)
      if (Math.abs(l.size - bodySize) < 0.6) fontCounts.set(l.fontName, (fontCounts.get(l.fontName) ?? 0) + l.text.length);
  const bodyFont = [...fontCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";

  // Typical distance between consecutive body lines.
  const gaps: number[] = [];
  for (const { lines } of pageLines) {
    for (let i = 1; i < lines.length; i++) {
      const a = lines[i - 1];
      const b = lines[i];
      if (a.column !== b.column) continue;
      if (Math.abs(a.size - bodySize) > 0.6 || Math.abs(b.size - bodySize) > 0.6) continue;
      const d = b.y - a.y;
      if (d > bodySize * 0.8 && d < bodySize * 2.5) gaps.push(d);
    }
  }
  const lineGap = median(gaps) || bodySize * 1.25;

  // ── 3. Margins: running headers/footers, page numbers, watermarks ─────────
  removeMarginalia(pageLines, bodySize, lineGap, report);
  progress(0.6);

  // ── 4. Footnotes, captions, table rows ───────────────────────────────────
  for (const pl of pageLines) removePageNotes(pl, bodySize, lineGap, report);
  progress(0.7);

  // ── 5. Page roles (front/back matter) ─────────────────────────────────────
  const skip = classifyPages(pageLines, report);
  progress(0.8);

  // ── 6. Blocks ─────────────────────────────────────────────────────────────
  const counts: InlineCounts = { citations: 0, superscripts: 0, links: 0 };
  const blocks = buildBlocks(pageLines, skip, bodySize, bodyFont, lineGap, report, counts);
  report.citations += counts.citations;
  report.superscripts += counts.superscripts;
  report.links += counts.links;
  progress(0.9);

  // ── 7. Chapters ───────────────────────────────────────────────────────────
  const { chapters, usedPageRanges } = buildChapters(blocks, pages.length, title);
  if (usedPageRanges) {
    warnings.push("No chapter headings were found, so the contents are divided by page range.");
  }
  if (report.twoColumnPages > 0) {
    warnings.push(
      `Two-column layout found on ${report.twoColumnPages} page${report.twoColumnPages === 1 ? "" : "s"}; columns are read left, then right.`,
    );
  }
  if (!chapters.some((c) => c.included && c.blocks.some((b) => b.kind === "paragraph"))) {
    warnings.push("Very little readable prose was found. Check the extracted text before listening.");
  }
  progress(1);

  return { title, author, chapters, report, warnings, scanned: false };
}

// ── Title ───────────────────────────────────────────────────────────────────

function fallbackTitle(pageLines: PageLines[], bodySize: number, options: CleanOptions): string {
  if (isUsableMetadata(options.metadataTitle)) return options.metadataTitle.trim();
  let best: Line | null = null;
  for (const { lines } of pageLines.slice(0, 3)) {
    for (const l of lines) {
      const words = countWords(l.text);
      if (words === 0 || words > 15 || l.size < bodySize * 1.4) continue;
      if (!best || l.size > best.size) best = l;
    }
  }
  if (best) return softenCaps(tidy(normalizeUnicode(best.text)));
  return prettifyFileName(options.fileName) || "Untitled";
}

// ── Stage 3 ─────────────────────────────────────────────────────────────────

function removeMarginalia(pageLines: PageLines[], bodySize: number, lineGap: number, report: CleaningReport) {
  const pageCount = pageLines.length;

  // Collect candidate margin lines (top and bottom bands of each page).
  const isBand = (pl: PageLines, idx: number): "top" | "bottom" | null => {
    const { page, lines } = pl;
    const l = lines[idx];
    const h = page.height || 792;
    if (l.y < h * 0.1) return "top";
    if (l.y > h * 0.9) return "bottom";
    // First / last line separated from the text by a large gap.
    if (idx === 0 && l.y < h * 0.16 && lines[1] && lines[1].y - l.y > lineGap * 1.9) return "top";
    if (idx === lines.length - 1 && l.y > h * 0.84 && lines[idx - 1] && l.y - lines[idx - 1].y > lineGap * 1.9)
      return "bottom";
    return null;
  };

  const bandSignatures = new Map<string, Set<number>>();
  const anySignatures = new Map<string, Set<number>>();
  pageLines.forEach((pl, pi) => {
    pl.lines.forEach((l, idx) => {
      const sig = signature(l.text);
      if (!sig) return;
      // Watermarks repeat verbatim, so they're matched on exact text (digits included).
      const exact = l.text.toLowerCase().replace(/\s+/g, " ").trim();
      if (!anySignatures.has(exact)) anySignatures.set(exact, new Set());
      anySignatures.get(exact)!.add(pi);
      if (isBand(pl, idx)) {
        if (!bandSignatures.has(sig)) bandSignatures.set(sig, new Set());
        bandSignatures.get(sig)!.add(pi);
      }
    });
  });

  const repeatThreshold = pageCount <= 6 ? 2 : 3;
  const watermarkThreshold = Math.max(4, Math.ceil(pageCount * 0.5));

  for (const pl of pageLines) {
    pl.lines = pl.lines.filter((l, idx) => {
      const band = isBand(pl, idx);
      const text = l.text.trim();
      if (band && PAGE_NUMBER.test(text)) {
        report.pageNumbers++;
        return false;
      }
      const sig = signature(text);
      // Small, short text in the top margin is a running head even when it never repeats
      // (e.g. a chapter title that appears on only one recto page).
      if (band === "top" && l.size <= bodySize * 0.95 && countWords(text) <= 12 && !TERMINAL.test(text)) {
        report.runningHeaders++;
        return false;
      }
      if (band && sig) {
        const pagesWith = bandSignatures.get(sig)?.size ?? 0;
        const smallish = l.size <= bodySize * 1.1;
        if (pagesWith >= repeatThreshold && (smallish || pagesWith >= pageCount * 0.3)) {
          report.runningHeaders++;
          return false;
        }
      }
      const exact = text.toLowerCase().replace(/\s+/g, " ");
      if (text.length >= 8 && pageCount >= 4 && (anySignatures.get(exact)?.size ?? 0) >= watermarkThreshold) {
        report.watermarks++;
        return false;
      }
      return true;
    });
    // A lone page number on the first/last line, even outside the bands.
    const first = pl.lines[0];
    if (first && PAGE_NUMBER.test(first.text.trim()) && first.text.trim().length <= 8) {
      pl.lines.shift();
      report.pageNumbers++;
    }
    const last = pl.lines[pl.lines.length - 1];
    if (last && PAGE_NUMBER.test(last.text.trim()) && last.text.trim().length <= 8) {
      pl.lines.pop();
      report.pageNumbers++;
    }
  }
}

// ── Stage 4 ─────────────────────────────────────────────────────────────────

function removePageNotes(pl: PageLines, bodySize: number, lineGap: number, report: CleaningReport) {
  const h = pl.page.height || 792;
  const drop = new Set<Line>();

  for (const column of [0, 1] as const) {
    const col = pl.lines.filter((l) => l.column === column);
    if (!col.length) continue;

    // Footnotes: a run of small-type lines at the bottom of the column.
    let start = col.length;
    for (let i = col.length - 1; i >= 0; i--) {
      const l = col[i];
      if (l.size < bodySize * 0.9 && l.size > 0 && l.y > h * 0.45) start = i;
      else break;
    }
    if (start < col.length) {
      const run = col.slice(start);
      const markers = run.filter((l) => FOOTNOTE_START.test(l.text.trim())).length;
      const gapAbove = start > 0 ? run[0].y - col[start - 1].y : 0;
      // Require evidence: a footnote marker, or clear separation from the body text.
      if (markers > 0 || gapAbove > lineGap * 1.6) {
        run.forEach((l) => drop.add(l));
        report.footnotes += Math.max(1, markers);
      }
    }
  }

  // Captions: "Figure 3.", "Table 2:" in smaller type, plus their continuation lines.
  for (let i = 0; i < pl.lines.length; i++) {
    const l = pl.lines[i];
    if (drop.has(l)) continue;
    if (CAPTION.test(l.text.trim()) && l.size < bodySize * 0.97) {
      drop.add(l);
      report.captions++;
      let j = i + 1;
      while (j < pl.lines.length && Math.abs(pl.lines[j].size - l.size) < 0.4 && pl.lines[j].size < bodySize * 0.97) {
        drop.add(pl.lines[j]);
        j++;
      }
    }
  }

  // Table rows: lines that split into several widely separated cells.
  for (const l of pl.lines) {
    if (l.tabular && !drop.has(l)) {
      drop.add(l);
      report.tableRows++;
    }
  }

  if (drop.size) pl.lines = pl.lines.filter((l) => !drop.has(l));
}

// ── Stage 5 ─────────────────────────────────────────────────────────────────

function classifyPages(pageLines: PageLines[], report: CleaningReport): Set<number> {
  const skip = new Set<number>();
  const n = pageLines.length;
  const frontLimit = Math.max(25, Math.ceil(n * 0.15));
  const words = pageLines.map((pl) => countWords(pl.lines.map((l) => l.text).join(" ")));

  const isProsePage = (i: number) => {
    const text = pageLines[i].lines.map((l) => l.text).join(" ");
    return words[i] >= 80 && (text.match(/[.!?]["”’)]?\s/g)?.length ?? 0) >= 3;
  };
  const firstProse = pageLines.findIndex((_, i) => isProsePage(i));

  let inContents = false;
  let inIndex = false;
  for (let i = 0; i < n; i++) {
    const { lines, page } = pageLines[i];
    if (!lines.length) continue;
    const texts = lines.map((l) => l.text.trim());
    const first = texts[0] ?? "";

    // Table of contents
    if (page.pageNumber <= frontLimit && i < n * 0.5) {
      const tocRatio = texts.filter((t) => t.length < 140 && !/[.!?]$/.test(t) && TOC_LINE.test(t)).length / texts.length;
      const titled = texts.slice(0, 3).some((t) => CONTENTS_TITLE.test(t));
      if ((titled && tocRatio >= 0.2) || (texts.length >= 5 && tocRatio >= 0.5) || (inContents && tocRatio >= 0.4)) {
        skip.add(i);
        addSkipped(report.skippedPages, page.pageNumber, "Table of contents");
        inContents = true;
        continue;
      }
    }
    inContents = false;

    // Copyright / imprint
    const joined = texts.join(" ");
    const markerHits = COPYRIGHT_MARKERS.filter((re) => re.test(joined)).length;
    if (markerHits >= 2 && words[i] < 450 && (i < Math.max(10, n * 0.2) || i > n * 0.9)) {
      skip.add(i);
      addSkipped(report.skippedPages, page.pageNumber, "Copyright page");
      continue;
    }

    // Title, half-title, dedication and epigraph pages before the prose starts
    if (firstProse > 0 && i < firstProse && i < 20 && words[i] < 40) {
      skip.add(i);
      addSkipped(report.skippedPages, page.pageNumber, "Title or dedication page");
      continue;
    }

    // Index
    if (i >= n * 0.6) {
      const idxRatio = texts.filter((t) => INDEX_LINE.test(t)).length / texts.length;
      const titled = /^index$/i.test(first) || /^(?:general|subject|name)\s+index$/i.test(first);
      if ((titled && idxRatio >= 0.25) || (texts.length >= 8 && idxRatio >= 0.45) || (inIndex && idxRatio >= 0.3)) {
        skip.add(i);
        addSkipped(report.skippedPages, page.pageNumber, "Index");
        inIndex = true;
        continue;
      }
    }
    inIndex = false;
  }
  return skip;
}

// ── Stage 6 ─────────────────────────────────────────────────────────────────

interface DraftBlock {
  kind: "heading" | "paragraph";
  text: string;
  page: number;
  size: number;
  chapterLevel?: boolean;
}

function buildBlocks(
  pageLines: PageLines[],
  skip: Set<number>,
  bodySize: number,
  bodyFont: string,
  lineGap: number,
  report: CleaningReport,
  counts: InlineCounts,
): DraftBlock[] {
  const blocks: DraftBlock[] = [];

  // Per page+column geometry: left margin and right edge of body text.
  const geometry = new Map<string, { left: number; right: number; width: number }>();
  pageLines.forEach(({ lines, page }) => {
    for (const column of [0, 1] as const) {
      const body = lines.filter((l) => l.column === column && Math.abs(l.size - bodySize) < 1);
      if (!body.length) continue;
      geometry.set(`${page.pageNumber}:${column}`, {
        left: mode(body.map((l) => Math.round(l.x))),
        right: percentile(body.map((l) => l.xEnd), 0.9),
        width: percentile(body.map((l) => l.xEnd - l.x), 0.75),
      });
    }
  });
  const geo = (l: Line) =>
    geometry.get(`${l.page}:${l.column}`) ?? { left: l.x, right: l.xEnd, width: l.xEnd - l.x };

  let para: { parts: string[]; page: number; size: number; last: Line } | null = null;
  let dropCap = "";

  const flush = () => {
    if (!para) return;
    const raw = normalizeUnicode(para.parts.join(""));
    const text = cleanInline(raw, counts);
    const hasLetters = /\p{L}/u.test(text);
    if (text && hasLetters) {
      const words = countWords(text);
      if (words <= 3 && !TERMINAL.test(text) && !/[:"”’]$/.test(text)) {
        report.fragments++;
      } else {
        blocks.push({ kind: "paragraph", text, page: para.page, size: para.size });
      }
    }
    para = null;
  };

  const append = (line: Line) => {
    let text = line.text.trim();
    if (dropCap) {
      text = dropCap + text;
      dropCap = "";
    }
    if (!para) {
      para = { parts: [text], page: line.page, size: line.size, last: line };
      return;
    }
    const prevText = para.parts[para.parts.length - 1];
    const join = joinAcrossLine(prevText, text);
    if (join === "dehyphenate") {
      para.parts[para.parts.length - 1] = prevText.slice(0, -1);
      report.hyphenationsJoined++;
    } else if (join === "space") {
      para.parts.push(" ");
    }
    para.parts.push(text);
    para.last = line;
  };

  for (let pi = 0; pi < pageLines.length; pi++) {
    if (skip.has(pi)) continue;
    const { lines, page } = pageLines[pi];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const prev = i > 0 ? lines[i - 1] : null;
      const next = i < lines.length - 1 ? lines[i + 1] : null;
      const text = line.text.trim();
      if (!text) continue;

      // Drop caps: a huge first letter set on its own line.
      if (line.size >= bodySize * 1.8 && /^\p{Lu}{1,2}$/u.test(text) && next && next.size < line.size * 0.7) {
        flush();
        dropCap = text;
        continue;
      }

      const gapBefore = prev && prev.column === line.column ? line.y - prev.y : Infinity;
      const gapAfter = next && next.column === line.column ? next.y - line.y : Infinity;
      if (isHeading(line, text, gapBefore, gapAfter, bodySize, bodyFont, lineGap, page.height)) {
        flush();
        const clean = softenCaps(tidy(normalizeUnicode(text)));
        const last = blocks[blocks.length - 1];
        // Merge stacked heading lines ("CHAPTER ONE" + "The Boy Who Lived").
        if (last && last.kind === "heading" && last.page === line.page && gapBefore < lineGap * 4) {
          last.text = LABEL_ONLY.test(last.text) ? `${last.text.replace(/\.$/, "")}: ${clean}` : `${last.text} ${clean}`;
          last.size = Math.max(last.size, line.size);
        } else {
          blocks.push({ kind: "heading", text: clean, page: line.page, size: line.size });
        }
        continue;
      }

      if (para) {
        const p = para as { parts: string[]; page: number; size: number; last: Line };
        const last = p.last;
        const g = geo(line);
        const lastGeo = geo(last);
        const lastText = last.text.trim();
        const lastEnded = TERMINAL.test(lastText) || /[:"”’]$/.test(lastText);
        const lastShort = last.xEnd < lastGeo.right - Math.max(last.size * 3, lastGeo.width * 0.12);
        const indented = line.x - g.left > line.size * 0.8 && line.x - g.left < line.size * 8;
        const sizeChanged = Math.abs(line.size - p.size) > p.size * 0.15;

        let startNew = false;
        if (sizeChanged) startNew = true;
        else if (line.page === last.page && line.column === last.column) {
          const gap = line.y - last.y;
          if (gap > lineGap * 1.55) startNew = true;
          else if (lastEnded && (indented || lastShort)) startNew = true;
        } else {
          // Page or column break: only a new paragraph if the old one clearly ended.
          if (lastEnded && (indented || lastShort)) startNew = true;
        }
        if (startNew) flush();
      }
      append(line);
    }
  }
  flush();
  markChapterLevels(blocks);
  return blocks;
}

function isHeading(
  line: Line,
  text: string,
  gapBefore: number,
  gapAfter: number,
  bodySize: number,
  bodyFont: string,
  lineGap: number,
  pageHeight: number,
): boolean {
  const words = countWords(text);
  if (words === 0 || words > 16 || text.length > 120) return false;
  if (/[,;]$/.test(text) || /\p{L}-$/u.test(text)) return false;
  if (/^[\d\s.,:;\-–—()%$€£]+$/.test(text) && !(line.size >= bodySize * 1.5 && LABEL_ONLY.test(text))) return false;

  const big = line.size >= bodySize * 1.18;
  const slightlyBig = line.size >= bodySize * 1.04;
  const isolated = gapBefore > lineGap * 1.8 && gapAfter > lineGap * 1.4;
  const caps = isAllCaps(text) && words <= 10;
  const endsSentence = /[.!?]$/.test(text) && !LABEL_ONLY.test(text);
  const nearTop = line.y < (pageHeight || 792) * 0.45;
  const distinctFont = !!bodyFont && line.fontName !== bodyFont;

  if (big && !(endsSentence && words > 8)) return true;
  if (CHAPTER_WORD.test(text) && (slightlyBig || isolated || caps) && words <= 12) return true;
  if (LABEL_ONLY.test(text) && (slightlyBig || (isolated && nearTop))) return true;
  if (caps && isolated && !endsSentence) return true;
  if (SECTION_WORD.test(text) && words <= 6 && !endsSentence && (slightlyBig || isolated || caps || distinctFont)) return true;
  if (NUMBERED_HEADING.test(text) && words <= 12 && !endsSentence && (slightlyBig || isolated || distinctFont)) return true;
  return false;
}

/** Decide which headings start chapters (vs. sub-sections inside a chapter). */
function markChapterLevels(blocks: DraftBlock[]) {
  const headings = blocks.filter((b) => b.kind === "heading");
  if (!headings.length) return;

  // The largest heading size that occurs more than once is usually the chapter size.
  const sizeCounts = new Map<number, number>();
  for (const h of headings) {
    const k = Math.round(h.size * 2) / 2;
    sizeCounts.set(k, (sizeCounts.get(k) ?? 0) + 1);
  }
  const repeated = [...sizeCounts.entries()].filter(([, c]) => c >= 2).map(([s]) => s);
  const chapterSize = repeated.length ? Math.max(...repeated) : Math.max(...sizeCounts.keys());

  for (const h of headings) {
    h.chapterLevel = CHAPTER_LEVEL_WORD.test(h.text) || LABEL_ONLY.test(h.text.split(":")[0]) || h.size >= chapterSize * 0.95;
  }

  // Too many "chapters" means sizes weren't discriminative; fall back to explicit labels.
  const chapterCount = headings.filter((h) => h.chapterLevel).length;
  const explicit = headings.filter((h) => CHAPTER_LEVEL_WORD.test(h.text) || LABEL_ONLY.test(h.text.split(":")[0]));
  const paragraphs = blocks.length - headings.length;
  if (chapterCount > Math.max(40, paragraphs / 3) && explicit.length >= 2) {
    for (const h of headings) h.chapterLevel = explicit.includes(h);
  }
}

// ── Stage 7 ─────────────────────────────────────────────────────────────────

function buildChapters(drafts: DraftBlock[], pageCount: number, title: string): { chapters: Chapter[]; usedPageRanges: boolean } {
  let blockSeq = 0;
  const toBlock = (d: DraftBlock): Block => ({ id: `b${(blockSeq++).toString(36)}`, kind: d.kind, text: d.text, page: d.page });
  const chapters: Chapter[] = [];
  let current: Chapter | null = null;
  const hasChapterHeadings = drafts.some((d) => d.chapterLevel);

  const startChapter = (titleText: string, page: number) => {
    current = { id: `c${chapters.length.toString(36)}`, title: titleText, blocks: [], included: true, startPage: page };
    chapters.push(current);
    return current;
  };

  if (hasChapterHeadings) {
    for (const d of drafts) {
      if (d.kind === "heading" && d.chapterLevel) {
        startChapter(d.text, d.page).blocks.push(toBlock(d));
      } else {
        (current ?? startChapter("Opening", d.page)).blocks.push(toBlock(d));
      }
    }
  } else if (pageCount > 30) {
    // Divide by ~12-page spans, always at paragraph boundaries.
    const span = 12;
    for (const d of drafts) {
      const c = current as Chapter | null;
      if (!c || (d.page - c.startPage >= span && d.kind === "paragraph")) {
        const end = Math.min(pageCount, d.page + span - 1);
        startChapter(`Pages ${d.page}–${end}`, d.page);
      }
      (current as unknown as Chapter).blocks.push(toBlock(d));
    }
    // Fix titles so ranges match actual content.
    chapters.forEach((c, i) => {
      const next = chapters[i + 1];
      const end = next ? next.startPage - 1 : (c.blocks[c.blocks.length - 1]?.page ?? c.startPage);
      c.title = end > c.startPage ? `Pages ${c.startPage}–${end}` : `Page ${c.startPage}`;
    });
  } else {
    const c = startChapter(title, drafts[0]?.page ?? 1);
    drafts.forEach((d) => c.blocks.push(toBlock(d)));
  }

  // Exclude back matter and reference lists by default (user can re-include).
  for (const c of chapters) {
    const bare = c.title.replace(/^(?:\d+|[ivxlcdm]+)[.:)]?\s+/i, "").replace(/[.:]$/, "").trim();
    if (BACK_MATTER.test(bare)) {
      c.included = false;
      c.excludedReason = /index/i.test(bare)
        ? "Index"
        : /reference|bibliograph|works cited|literature|sources|reading/i.test(bare)
          ? "Reference list"
          : /notes/i.test(bare)
            ? "Notes"
            : /contents|list of|abbreviations/i.test(bare)
              ? "Front matter"
              : "Back matter";
      continue;
    }
    if (APPENDIX.test(bare)) {
      c.included = false;
      c.excludedReason = "Appendix";
      continue;
    }
    const paras = c.blocks.filter((b) => b.kind === "paragraph");
    if (paras.length >= 5) {
      const refLike = paras.filter((p) => REFERENCE_LIKE.test(p.text) && p.text.length < 600).length;
      if (refLike / paras.length >= 0.6) {
        c.included = false;
        c.excludedReason = "Reference list";
      }
    }
  }

  // Drop empty chapters (heading only, no prose) by folding them into the next.
  const result: Chapter[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i];
    const hasProse = c.blocks.some((b) => b.kind === "paragraph");
    const next = chapters[i + 1];
    if (!hasProse && next && c.included === next.included) {
      next.blocks.unshift(...c.blocks);
      next.startPage = c.startPage;
      if (/^(?:part|book)\b/i.test(c.title)) next.title = `${c.title} — ${next.title}`;
      continue;
    }
    if (c.blocks.length) result.push(c);
  }

  // A tiny opening section (title, author lines, affiliations) reads better as
  // the start of the first real section than as a chapter of its own.
  const first = result[0];
  const second = result[1];
  if (first && second && first.included && second.included) {
    const prose = first.blocks.filter((b) => b.kind === "paragraph").reduce((n, b) => n + countWords(b.text), 0);
    if (prose < 40 && first.blocks.length <= 6) {
      first.blocks.push(...second.blocks);
      result.splice(1, 1);
    }
  }

  return { chapters: result, usedPageRanges: !hasChapterHeadings && pageCount > 30 };
}
