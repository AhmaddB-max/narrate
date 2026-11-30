import type { Book, ReadingPosition } from "@/types/book";
import { countWords, splitSentences } from "./sentences";

/**
 * The narration index flattens a book's included chapters into a single list
 * of speakable segments (sentences). The player addresses everything by
 * segment index; the reader maps indexes back to blocks for highlighting.
 */

export interface Segment {
  index: number;
  text: string;
  blockId: string;
  chapterIndex: number;
  /** Sentence number within its block. */
  sentence: number;
  isHeading: boolean;
  endsBlock: boolean;
}

export interface NarrationIndex {
  segments: Segment[];
  /** blockId → first segment index */
  blockStart: Map<string, number>;
  /** blockId → sentences */
  blockSentences: Map<string, string[]>;
  /** chapter index (in book.chapters) → first segment index, or -1 if excluded/empty */
  chapterStart: number[];
  /** cumulative word count before each segment, plus a final total */
  wordsBefore: number[];
  totalWords: number;
}

export function buildNarrationIndex(book: Book): NarrationIndex {
  const segments: Segment[] = [];
  const blockStart = new Map<string, number>();
  const blockSentences = new Map<string, string[]>();
  const chapterStart: number[] = [];
  const wordsBefore: number[] = [];
  let words = 0;

  book.chapters.forEach((chapter, chapterIndex) => {
    if (!chapter.included) {
      chapterStart.push(-1);
      for (const block of chapter.blocks) blockSentences.set(block.id, splitSentences(block.text));
      return;
    }
    chapterStart.push(segments.length);
    for (const block of chapter.blocks) {
      const sentences = block.kind === "heading" ? [block.text] : splitSentences(block.text);
      blockSentences.set(block.id, sentences);
      if (!sentences.length) continue;
      blockStart.set(block.id, segments.length);
      sentences.forEach((text, sentence) => {
        wordsBefore.push(words);
        words += countWords(text);
        segments.push({
          index: segments.length,
          text,
          blockId: block.id,
          chapterIndex,
          sentence,
          isHeading: block.kind === "heading",
          endsBlock: sentence === sentences.length - 1,
        });
      });
    }
    if (chapterStart[chapterIndex] === segments.length) chapterStart[chapterIndex] = -1;
  });
  wordsBefore.push(words);
  return { segments, blockStart, blockSentences, chapterStart, wordsBefore, totalWords: words };
}

/** Map a stored position to a segment index, surviving edits to the text. */
export function resolvePosition(index: NarrationIndex, position: ReadingPosition | undefined): number {
  if (!position || index.segments.length === 0) return 0;
  const start = index.blockStart.get(position.blockId);
  if (start !== undefined) {
    const seg = index.segments[start + position.sentence];
    if (seg && seg.blockId === position.blockId) return seg.index;
    return start;
  }
  return Math.min(Math.max(0, position.segment), index.segments.length - 1);
}

export function positionFor(index: NarrationIndex, segment: number): ReadingPosition | null {
  const seg = index.segments[segment];
  if (!seg) return null;
  return { blockId: seg.blockId, sentence: seg.sentence, segment };
}

/** Index of the first segment of the block containing `segment`. */
export function blockStartOf(index: NarrationIndex, segment: number): number {
  const seg = index.segments[segment];
  return seg ? (index.blockStart.get(seg.blockId) ?? segment) : 0;
}

export function nextBlockStart(index: NarrationIndex, segment: number): number {
  let i = segment;
  const current = index.segments[segment]?.blockId;
  while (i < index.segments.length && index.segments[i].blockId === current) i++;
  return Math.min(i, index.segments.length - 1);
}

export function prevBlockStart(index: NarrationIndex, segment: number): number {
  const start = blockStartOf(index, segment);
  // If we're more than a sentence into the block, go to its start (like a "previous track" button).
  if (segment - start >= 1) return start;
  return start > 0 ? blockStartOf(index, start - 1) : 0;
}

/** Average narration pace for time estimates, in words per minute at 1×. */
export const WORDS_PER_MINUTE = 160;

export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0 min";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${Math.max(1, m)} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function bookWordCount(book: Book): number {
  let n = 0;
  for (const c of book.chapters) if (c.included) for (const b of c.blocks) n += countWords(b.text);
  return n;
}
