"use client";

import { useMemo } from "react";
import { BookmarkIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, LoaderCircleIcon, PauseIcon, PlayIcon, RotateCcwIcon, SkipBackIcon, SkipForwardIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { BookCover } from "@/components/library/book-cover";
import { Slider } from "@/components/ui/slider";
import { usePlayerStore } from "@/lib/store/player-store";
import { RATE_PRESETS, useSettingsStore } from "@/lib/store/settings-store";
import { WORDS_PER_MINUTE, type NarrationIndex } from "@/lib/text/narration";
import { narrator } from "@/lib/tts/controller";
import { cn } from "@/lib/utils";
import type { Book } from "@/types/book";

/** "12:05" from minutes. */
function clock(minutes: number): string {
  const total = Math.max(0, Math.round(minutes * 60));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

/** The sentence being read, with the spoken word marked: the page's highlighter and pen, large. */
function LiveLine({ text }: { text: string }) {
  const word = usePlayerStore((s) => s.word);
  const status = usePlayerStore((s) => s.status);
  if (!word || status !== "playing") return <p className="now-line">{text}</p>;
  const [a, b] = word;
  return (
    <p className="now-line">
      {text.slice(0, a)}
      <span className="now-word">{text.slice(a, b)}</span>
      {text.slice(b)}
    </p>
  );
}

/**
 * Full-screen "now playing" view (the phone's lock screen, inside the app):
 * the book's cover, the sentence being read with the word being said, the
 * chapter's progress and large controls within thumb reach.
 */
export function NowPlaying({
  open,
  onOpenChange,
  book,
  index,
  bookmarkedHere,
  onToggleBookmark,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  book: Book;
  index: NarrationIndex;
  bookmarkedHere: boolean;
  onToggleBookmark: () => void;
}) {
  const status = usePlayerStore((s) => s.status);
  const current = usePlayerStore((s) => s.index);
  const rate = useSettingsStore((s) => s.rate);
  const set = useSettingsStore((s) => s.set);
  const seg = index.segments[current];
  const chapter = seg ? book.chapters[seg.chapterIndex] : undefined;
  const playing = status === "playing" || status === "loading";

  const range = useMemo(() => {
    const ci = seg?.chapterIndex ?? 0;
    const start = Math.max(0, index.chapterStart[ci] ?? 0);
    const end = index.chapterStart.slice(ci + 1).find((x) => x >= 0) ?? index.segments.length;
    return { start, end: Math.max(start + 1, end) };
  }, [index, seg?.chapterIndex]);
  const wordsIn = (from: number, to: number) => (index.wordsBefore[to] ?? index.totalWords) - (index.wordsBefore[from] ?? 0);
  const elapsed = wordsIn(range.start, current) / WORDS_PER_MINUTE / rate;
  const left = wordsIn(current, range.end) / WORDS_PER_MINUTE / rate;
  const nextRate = RATE_PRESETS[(RATE_PRESETS.findIndex((r) => Math.abs(r - rate) < 0.001) + 1) % RATE_PRESETS.length];

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-[#0b0f19]/45 backdrop-blur-[2px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="now-sheet fixed inset-x-0 top-[max(env(safe-area-inset-top),2.75rem)] bottom-0 z-50 flex flex-col overflow-y-auto rounded-t-[1.4rem] border-t bg-background text-foreground outline-none data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[calc(100dvh-2rem)] sm:w-[min(30rem,calc(100%-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:shadow-[var(--shadow-float)] sm:data-[state=closed]:slide-out-to-bottom-0 sm:data-[state=open]:slide-in-from-bottom-0"
        >
          <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-foreground/15 sm:hidden" aria-hidden="true" />
          <div className="flex items-center justify-between px-4 pt-2 sm:pt-3">
            <DialogPrimitive.Close className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Close now playing">
              <ChevronDownIcon className="size-6" />
            </DialogPrimitive.Close>
            <DialogPrimitive.Title className="min-w-0 truncate px-2 text-center text-[13px] font-medium text-muted-foreground">{book.title}</DialogPrimitive.Title>
            <button
              onClick={onToggleBookmark}
              aria-pressed={bookmarkedHere}
              aria-label="Bookmark this sentence"
              className="flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <BookmarkIcon className={cn("size-5", bookmarkedHere && "fill-primary text-primary")} />
            </button>
          </div>

          <div className="flex flex-1 flex-col px-7 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
            <div className="flex items-end gap-4">
              <BookCover title={book.title} author={book.author} seed={book.id} size="sm" className="w-[5.5rem] shrink-0 shadow-[var(--shadow-float)]" />
              <div className="min-w-0 pb-1">
                <p className="font-serif text-[1.35rem] leading-tight font-medium text-balance">{chapter?.title ?? book.title}</p>
                {book.author && <p className="mt-1 truncate text-sm text-muted-foreground">{book.author}</p>}
              </div>
            </div>

            <div className="mt-7 min-h-[9.5rem] flex-1" aria-live="off">
              {seg ? <LiveLine key={current} text={seg.text} /> : null}
            </div>

            <div className="mt-6">
              <Slider
                min={0}
                max={Math.max(1, range.end - range.start - 1)}
                step={1}
                value={[Math.min(Math.max(0, current - range.start), range.end - range.start - 1)]}
                onValueCommit={([v]) => narrator.seek(range.start + v)}
                thumbLabel="Position in chapter"
              />
              <div className="mt-2 flex justify-between text-xs text-muted-foreground tabular-nums">
                <span>{clock(elapsed)}</span>
                <span>−{clock(left)}</span>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between">
              <button className="now-btn" onClick={() => narrator.prevParagraph()} aria-label="Previous paragraph">
                <SkipBackIcon className="size-6" />
              </button>
              <button className="now-btn" onClick={() => narrator.prev()} aria-label="Previous sentence">
                <ChevronLeftIcon className="size-7" />
              </button>
              <button
                onClick={() => narrator.toggle()}
                aria-label={playing ? "Pause" : status === "ended" ? "Listen again from the start" : "Play"}
                className="flex size-[4.5rem] items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[var(--shadow-float)] transition-transform active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
              >
                {status === "loading" ? (
                  <LoaderCircleIcon className="size-7 animate-spin" />
                ) : playing ? (
                  <PauseIcon className="size-7 fill-current" />
                ) : status === "ended" ? (
                  <RotateCcwIcon className="size-7" />
                ) : (
                  <PlayIcon className="ml-1 size-7 fill-current" />
                )}
              </button>
              <button className="now-btn" onClick={() => narrator.next()} aria-label="Next sentence">
                <ChevronRightIcon className="size-7" />
              </button>
              <button className="now-btn" onClick={() => narrator.nextParagraph()} aria-label="Next paragraph">
                <SkipForwardIcon className="size-6" />
              </button>
            </div>

            <div className="mt-6 flex justify-center">
              <button
                onClick={() => set({ rate: nextRate })}
                className="rounded-full border px-4 py-1.5 text-sm font-medium tabular-nums hover:bg-accent"
                aria-label={`Speed ${rate}×, change to ${nextRate}×`}
              >
                {rate.toFixed(2).replace(/\.?0+$/, "") || "1"}× speed
              </button>
            </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
