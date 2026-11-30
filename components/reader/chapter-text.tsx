"use client";

import { memo } from "react";
import type { NarrationIndex } from "@/lib/text/narration";
import type { Chapter } from "@/types/book";

/**
 * Renders one chapter as book typography. Every narrated sentence is a span
 * carrying its global segment index (data-seg); the reader highlights the
 * active one by toggling a data attribute directly on the DOM, so playback
 * never re-renders this tree.
 */
export const ChapterText = memo(function ChapterText({
  chapter,
  index,
  bookmarked,
}: {
  chapter: Chapter;
  index: NarrationIndex;
  bookmarked: Set<number>;
}) {
  let headingCount = 0;
  return (
    <div className="reader-prose">
      {chapter.blocks.map((block) => {
        const sentences = index.blockSentences.get(block.id) ?? [block.text];
        const start = chapter.included ? index.blockStart.get(block.id) : undefined;
        const spans = sentences.map((s, i) => {
          const seg = start !== undefined ? start + i : undefined;
          return (
            <span key={i}>
              <span
                className={seg !== undefined ? "seg" : undefined}
                data-seg={seg}
                data-bookmarked={seg !== undefined && bookmarked.has(seg) ? true : undefined}
              >
                {s}
              </span>
              {i < sentences.length - 1 ? " " : null}
            </span>
          );
        });
        if (block.kind === "heading") {
          const first = headingCount++ === 0;
          return first ? (
            <h2
              key={block.id}
              id={block.id}
              className="mb-10 font-serif text-[1.55em] leading-tight font-medium tracking-[-0.01em] text-balance"
            >
              {spans}
            </h2>
          ) : (
            <h3 key={block.id} id={block.id} className="mt-10 mb-4 font-serif text-[1.08em] font-semibold">
              {spans}
            </h3>
          );
        }
        return (
          <p key={block.id} id={block.id}>
            {spans}
          </p>
        );
      })}
    </div>
  );
});
