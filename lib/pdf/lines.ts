import type { Line, RawItem, RawPage } from "./types";

/**
 * Groups a page's text items into visual lines, in reading order.
 *
 * pdf.js gives us positioned text runs, not lines. We:
 *   1. drop raised, small superscript markers (footnote references) before grouping,
 *   2. cluster items by baseline,
 *   3. split each cluster into "segments" wherever there is a wide horizontal gap,
 *   4. detect two-column layouts from where those gaps fall, and
 *   5. emit lines column by column so the text reads top-to-bottom, left-to-right.
 */

const SUPERSCRIPT_TEXT = /^[\s\d*†‡§¶,\-–]+$/;

export interface LineBuildResult {
  lines: Line[];
  superscriptsRemoved: number;
  twoColumn: boolean;
}

interface Segment {
  items: RawItem[];
  x: number;
  xEnd: number;
  y: number;
  size: number;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Weighted mode of font sizes (by character count), rounded to 0.5pt. */
export function dominantSize(items: { size: number; str?: string; text?: string }[]): number {
  const counts = new Map<number, number>();
  for (const it of items) {
    const len = (it.str ?? it.text ?? "").trim().length;
    if (!len || it.size <= 0) continue;
    const key = Math.round(it.size * 2) / 2;
    counts.set(key, (counts.get(key) ?? 0) + len);
  }
  let best = 0;
  let bestCount = -1;
  for (const [size, count] of counts) {
    if (count > bestCount) {
      best = size;
      bestCount = count;
    }
  }
  return best || 10;
}

/**
 * Remove superscript footnote markers. A superscript is a short run of digits or
 * symbols, noticeably smaller than its neighbours and sitting above their baseline.
 */
function stripSuperscripts(items: RawItem[], bodySize: number): { kept: RawItem[]; removed: number } {
  const kept: RawItem[] = [];
  let removed = 0;
  for (const it of items) {
    const text = it.str.trim();
    if (text && text.length <= 6 && SUPERSCRIPT_TEXT.test(text) && it.size < bodySize * 0.82) {
      // Look for a normal-size neighbour whose baseline is a little *below* this item.
      const raisedNeighbour = items.some(
        (other) =>
          other !== it &&
          other.size >= bodySize * 0.9 &&
          other.y - it.y > bodySize * 0.15 &&
          other.y - it.y < bodySize * 0.8 &&
          // horizontally adjacent (within ~1.5em)
          Math.abs(other.x + other.width - it.x) < bodySize * 1.5,
      );
      if (raisedNeighbour) {
        removed++;
        continue;
      }
    }
    kept.push(it);
  }
  return { kept, removed };
}

function joinItems(items: RawItem[]): string {
  let out = "";
  let prev: RawItem | null = null;
  for (const it of items) {
    if (prev) {
      const gap = it.x - (prev.x + prev.width);
      const needsSpace =
        gap > Math.min(prev.size, it.size) * 0.18 && !out.endsWith(" ") && !it.str.startsWith(" ");
      if (needsSpace) out += " ";
    }
    out += it.str;
    prev = it;
  }
  return out.replace(/\s+/g, " ").trim();
}

function toSegments(cluster: RawItem[]): Segment[] {
  const sorted = [...cluster].sort((a, b) => a.x - b.x);
  const segments: Segment[] = [];
  let current: RawItem[] = [];
  let currentEnd = -Infinity;
  for (const it of sorted) {
    if (!it.str.trim()) {
      // Whitespace-only runs carry no position information worth keeping.
      continue;
    }
    const gapLimit = Math.max(it.size, 6) * 1.6;
    if (current.length && it.x - currentEnd > gapLimit) {
      segments.push(makeSegment(current));
      current = [];
    }
    current.push(it);
    currentEnd = Math.max(currentEnd, it.x + it.width);
  }
  if (current.length) segments.push(makeSegment(current));
  return segments;
}

function makeSegment(items: RawItem[]): Segment {
  const x = Math.min(...items.map((i) => i.x));
  const xEnd = Math.max(...items.map((i) => i.x + i.width));
  return {
    items,
    x,
    xEnd,
    y: median(items.map((i) => i.y)),
    size: dominantSize(items),
  };
}

export function buildLines(page: RawPage, bodySizeHint?: number): LineBuildResult {
  const nonEmpty = page.items.filter((i) => i.str.trim().length > 0 || i.str === " ");
  if (nonEmpty.length === 0) return { lines: [], superscriptsRemoved: 0, twoColumn: false };

  const bodySize = bodySizeHint ?? dominantSize(nonEmpty);
  const { kept, removed } = stripSuperscripts(nonEmpty, bodySize);

  // ── 1. Cluster by baseline ────────────────────────────────────────────────
  const byY = [...kept].sort((a, b) => a.y - b.y || a.x - b.x);
  const clusters: RawItem[][] = [];
  for (const it of byY) {
    const last = clusters[clusters.length - 1];
    if (last) {
      const refY = median(last.map((i) => i.y));
      const tol = Math.max(Math.min(it.size, bodySize) * 0.4, 1.5);
      if (Math.abs(it.y - refY) <= tol) {
        last.push(it);
        continue;
      }
    }
    clusters.push([it]);
  }

  // ── 2. Split clusters into horizontal segments ────────────────────────────
  const rows = clusters.map(toSegments).filter((r) => r.length > 0);

  // ── 3. Two-column detection ───────────────────────────────────────────────
  // In a two-column page most text segments are narrower than half the page and
  // start either near the left margin or just right of the middle. Baselines in
  // the two columns rarely line up, so we look at segments, not rows.
  const W = page.width || 612;
  const segs = rows.flat().filter((s) => s.items.reduce((n, i) => n + i.str.trim().length, 0) > 3);
  const narrow = (s: Segment) => s.xEnd - s.x < W * 0.55;
  const leftSegs = segs.filter((s) => narrow(s) && s.x < W * 0.42 && s.xEnd < W * 0.58);
  const rightSegs = segs.filter((s) => narrow(s) && s.x > W * 0.42);
  const twoColumn =
    segs.length >= 10 && leftSegs.length / segs.length >= 0.25 && rightSegs.length / segs.length >= 0.25;
  const gutter = twoColumn
    ? (percentile(leftSegs.map((s) => s.xEnd), 0.95) + percentile(rightSegs.map((s) => s.x), 0.05)) / 2
    : W / 2;

  const lines: Line[] = [];
  const toLine = (seg: Segment | Segment[], column: 0 | 1, tabular = false): Line | null => {
    const segs = Array.isArray(seg) ? seg : [seg];
    const items = segs.flatMap((s) => s.items).sort((a, b) => a.x - b.x);
    const text = segs.length > 1 ? segs.map((s) => joinItems(s.items)).join(" ") : joinItems(items);
    if (!text) return null;
    return {
      text,
      x: Math.min(...segs.map((s) => s.x)),
      xEnd: Math.max(...segs.map((s) => s.xEnd)),
      y: median(segs.map((s) => s.y)),
      size: dominantSize(items),
      fontName: mostCommon(items.map((i) => i.fontName)),
      page: page.pageNumber,
      column,
      tabular,
    };
  };

  if (!twoColumn) {
    for (const row of rows) {
      // 3+ wide gaps on one baseline in single-column text is almost always a table row.
      const line = toLine(row, 0, row.length >= 3);
      if (line) lines.push(line);
    }
    return { lines, superscriptsRemoved: removed, twoColumn: false };
  }

  // Two columns: full-width rows (titles, spanning headings) stay in place
  // relative to the column blocks; column segments are emitted left then right.
  const left: Line[] = [];
  const right: Line[] = [];
  const spanningTop: Line[] = [];
  const spanningBottom: Line[] = [];
  // Spanning lines above the bulk of the column text (titles, author lists) go first.
  const columnYs = segs.filter((s) => !(s.x < gutter - 4 && s.xEnd > gutter + 4)).map((s) => s.y);
  const firstColumnY = percentile(columnYs, 0.1);

  for (const row of rows) {
    for (const seg of row) {
      const spans = seg.x < gutter - 4 && seg.xEnd > gutter + 4;
      const isLeft = !spans && seg.xEnd <= gutter + 4;
      const line = toLine(seg, isLeft || spans ? 0 : 1);
      if (!line) continue;
      if (spans) (seg.y <= firstColumnY ? spanningTop : spanningBottom).push(line);
      else (isLeft ? left : right).push(line);
    }
  }
  const byYAsc = (a: Line, b: Line) => a.y - b.y;
  lines.push(
    ...spanningTop.sort(byYAsc),
    ...left.sort(byYAsc),
    ...right.sort(byYAsc),
    ...spanningBottom.sort(byYAsc),
  );
  return { lines, superscriptsRemoved: removed, twoColumn: true };
}

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  let best = values[0] ?? "";
  let bestCount = 0;
  for (const v of values) {
    const c = (counts.get(v) ?? 0) + 1;
    counts.set(v, c);
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}
