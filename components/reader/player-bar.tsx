"use client";

import { useMemo, useRef, useState } from "react";
import {
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  AudioLinesIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SparklesIcon,
  Volume1Icon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { BookCover } from "@/components/library/book-cover";
import { VoiceSelect } from "@/components/settings/voice-select";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Tooltip } from "@/components/ui/tooltip";
import { usePlayerStore } from "@/lib/store/player-store";
import { RATE_MAX, RATE_MIN, RATE_PRESETS, useSettingsStore } from "@/lib/store/settings-store";
import { formatDuration, WORDS_PER_MINUTE, type NarrationIndex } from "@/lib/text/narration";
import { narrator } from "@/lib/tts/controller";
import { useKokoroStore } from "@/lib/tts/kokoro/engine";
import { PROVIDERS } from "@/lib/tts/registry";
import { cn } from "@/lib/utils";
import type { Book } from "@/types/book";

export function PlayerBar({
  book,
  index,
  bookmarkedHere,
  onToggleBookmark,
  onOpenSettings,
  explanationAvailable,
  onShowExplanation,
  onOpenNowPlaying,
}: {
  book: Book;
  index: NarrationIndex;
  bookmarkedHere: boolean;
  onToggleBookmark: () => void;
  onOpenSettings: () => void;
  explanationAvailable: boolean;
  onShowExplanation: () => void;
  onOpenNowPlaying: () => void;
}) {
  const status = usePlayerStore((s) => s.status);
  const current = usePlayerStore((s) => s.index);
  const rate = useSettingsStore((s) => s.rate);
  const volume = useSettingsStore((s) => s.volume);
  const muted = useSettingsStore((s) => s.muted);
  const provider = useSettingsStore((s) => s.provider);
  const set = useSettingsStore((s) => s.set);

  const seg = index.segments[current];
  const chapter = seg ? book.chapters[seg.chapterIndex] : undefined;
  const playing = status === "playing" || status === "loading";
  const wordsLeft = index.totalWords - (index.wordsBefore[current] ?? 0);
  const minutesLeft = wordsLeft / WORDS_PER_MINUTE / rate;

  // Chapter-local remaining time
  const chapterEnd = useMemo(() => {
    if (!seg) return index.segments.length;
    const next = index.chapterStart.slice(seg.chapterIndex + 1).find((s) => s >= 0);
    return next ?? index.segments.length;
  }, [index, seg]);
  const chapterMinutesLeft = ((index.wordsBefore[chapterEnd] ?? index.totalWords) - (index.wordsBefore[current] ?? 0)) / WORDS_PER_MINUTE / rate;

  const kokoro = useKokoroStore();
  const preparing =
    provider === "kokoro" && status === "loading"
      ? kokoro.status === "downloading"
        ? `Downloading the narrator voice (one time), ${Math.round(kokoro.progress * 100)}%`
        : kokoro.status === "warming"
          ? "Starting the narrator voice…"
          : "Preparing narration…"
      : null;

  const VolumeIcon = muted || volume === 0 ? VolumeXIcon : volume < 0.5 ? Volume1Icon : Volume2Icon;

  return (
    <div
      className="fixed inset-x-0 bottom-0 z-30 border-t bg-card/92 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl supports-[backdrop-filter]:bg-card/80"
      role="region"
      aria-label="Narration controls"
    >
      <Scrubber book={book} index={index} current={current} />
      <div className="mx-auto grid h-[72px] max-w-[1400px] grid-cols-[1fr_auto] items-center gap-2 px-3 sm:grid-cols-[1fr_auto_1fr] sm:gap-3 sm:px-5">
        {/* Now playing: opens the full player */}
        <button
          onClick={onOpenNowPlaying}
          aria-label="Open now playing"
          className="-mx-1.5 flex min-w-0 items-center gap-3 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-accent/70 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <BookCover title={book.title} seed={book.id} size="xs" className="w-8 shrink-0" />
          <span className="min-w-0">
            <span className="block truncate font-serif text-[14px] leading-snug font-medium">{chapter?.title ?? book.title}</span>
            <span className="block truncate text-xs text-muted-foreground tabular-nums">
              {preparing ?? (status === "ended" ? "Finished" : `${formatDuration(chapterMinutesLeft)} left in chapter`)}
              {!preparing && <span className="hidden lg:inline">, {formatDuration(minutesLeft)} in book</span>}
            </span>
          </span>
        </button>

        {/* Transport */}
        <div className="flex items-center gap-0 sm:gap-1">
          <Tooltip label="Previous paragraph" shortcut="⇧←">
            <Button variant="quiet" size="icon" className="hidden sm:inline-flex" onClick={() => narrator.prevParagraph()} aria-label="Previous paragraph">
              <SkipBackIcon />
            </Button>
          </Tooltip>
          <Tooltip label="Previous sentence" shortcut="←">
            <Button variant="quiet" size="icon" onClick={() => narrator.prev()} aria-label="Previous sentence">
              <ChevronLeftIcon className="size-5" />
            </Button>
          </Tooltip>
          <Tooltip label={playing ? "Pause" : status === "ended" ? "Listen again" : "Play"} shortcut="Space">
            <button
              onClick={() => narrator.toggle()}
              aria-label={playing ? "Pause" : status === "ended" ? "Listen again from the start" : "Play"}
              className="mx-1 flex size-[3.25rem] items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-transform hover:scale-[1.04] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:size-12"
            >
              {status === "loading" ? (
                <LoaderCircleIcon className="size-5 animate-spin" />
              ) : playing ? (
                <PauseIcon className="size-5 fill-current" />
              ) : status === "ended" ? (
                <RotateCcwIcon className="size-5" />
              ) : (
                <PlayIcon className="ml-0.5 size-5 fill-current" />
              )}
            </button>
          </Tooltip>
          <Tooltip label="Next sentence" shortcut="→">
            <Button variant="quiet" size="icon" onClick={() => narrator.next()} aria-label="Next sentence">
              <ChevronRightIcon className="size-5" />
            </Button>
          </Tooltip>
          <Tooltip label="Next paragraph" shortcut="⇧→">
            <Button variant="quiet" size="icon" className="hidden sm:inline-flex" onClick={() => narrator.nextParagraph()} aria-label="Next paragraph">
              <SkipForwardIcon />
            </Button>
          </Tooltip>
        </div>

        {/* Secondary controls (on a phone they're in the full player) */}
        <div className="hidden items-center justify-end gap-0.5 sm:flex">
          <Popover>
            <Tooltip label="Speed" shortcut="[ ]">
              <PopoverTrigger asChild>
                <Button variant="quiet" size="sm" className="w-14 px-0 tabular-nums" aria-label={`Speed ${rate}×`}>
                  {formatRate(rate)}×
                </Button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" className="w-64">
              <p className="mb-3 text-sm font-medium">Speed</p>
              <div className="mb-4 grid grid-cols-6 gap-1">
                {RATE_PRESETS.map((r) => (
                  <button
                    key={r}
                    onClick={() => set({ rate: r })}
                    className={cn(
                      "rounded-md py-1.5 text-xs tabular-nums transition-colors",
                      Math.abs(rate - r) < 0.001 ? "bg-primary text-primary-foreground" : "hover:bg-accent",
                    )}
                  >
                    {formatRate(r)}
                  </button>
                ))}
              </div>
              <Slider min={RATE_MIN} max={RATE_MAX} step={0.05} value={[rate]} onValueChange={([v]) => set({ rate: v })} thumbLabel="Speed" />
            </PopoverContent>
          </Popover>

          <Popover>
            <Tooltip label="Volume">
              <PopoverTrigger asChild>
                <Button variant="quiet" size="icon" aria-label="Volume" className="hidden sm:inline-flex">
                  <VolumeIcon />
                </Button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" className="w-60">
              <div className="flex items-center gap-3">
                <Button variant="quiet" size="icon-sm" onClick={() => set({ muted: !muted })} aria-label={muted ? "Unmute" : "Mute"}>
                  <VolumeIcon />
                </Button>
                <Slider min={0} max={1} step={0.05} value={[muted ? 0 : volume]} onValueChange={([v]) => set({ volume: v, muted: v === 0 })} thumbLabel="Volume" />
                <span className="w-9 text-right text-xs text-muted-foreground tabular-nums">{Math.round((muted ? 0 : volume) * 100)}%</span>
              </div>
              {provider === "web-speech" && (
                <p className="mt-3 text-xs text-muted-foreground">Device voices apply volume from the next sentence.</p>
              )}
            </PopoverContent>
          </Popover>

          <Popover>
            <Tooltip label="Voice">
              <PopoverTrigger asChild>
                <Button variant="quiet" size="icon" aria-label="Choose voice">
                  <AudioLinesIcon />
                </Button>
              </PopoverTrigger>
            </Tooltip>
            <PopoverContent align="end" className="w-80">
              <p className="text-sm font-medium">Voice</p>
              <p className="mt-0.5 mb-3 text-xs text-muted-foreground">{PROVIDERS.find((p) => p.id === provider)?.label}</p>
              <VoiceSelect />
              <Button variant="link" size="sm" className="mt-2 h-auto text-xs" onClick={onOpenSettings}>
                Change voice engine
              </Button>
            </PopoverContent>
          </Popover>

          <Tooltip label={bookmarkedHere ? "Remove bookmark" : "Bookmark this sentence"} shortcut="B">
            <Button variant="quiet" size="icon" onClick={onToggleBookmark} aria-pressed={bookmarkedHere} aria-label="Bookmark this sentence">
              <BookmarkIcon className={cn(bookmarkedHere && "fill-primary text-primary")} />
            </Button>
          </Tooltip>

          {explanationAvailable && (
            <Tooltip label="Show explanation">
              <Button variant="quiet" size="icon" onClick={onShowExplanation} aria-label="Show explanation" className="hidden md:inline-flex">
                <SparklesIcon />
              </Button>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}

function formatRate(r: number) {
  return r.toFixed(2).replace(/\.?0+$/, "") || "1";
}

/** Whole-book progress line with chapter ticks. Click or drag to jump. */
function Scrubber({ book, index, current }: { book: Book; index: NarrationIndex; current: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; seg: number; width: number } | null>(null);
  const total = Math.max(1, index.segments.length - 1);
  const pct = (current / total) * 100;

  const segAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return { x: clientX - r.left, seg: Math.round(f * total), width: r.width };
  };
  const hoverChapter = hover ? book.chapters[index.segments[hover.seg]?.chapterIndex ?? 0] : undefined;
  const seg = index.segments[current];

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label="Position in book"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      aria-valuetext={`${Math.round(pct)}%, ${seg ? book.chapters[seg.chapterIndex]?.title : ""}`}
      className="group absolute inset-x-0 -top-[7px] h-[14px] cursor-pointer touch-none focus-visible:outline-none"
      onPointerMove={(e) => setHover(segAt(e.clientX))}
      onPointerLeave={() => setHover(null)}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        narrator.seek(segAt(e.clientX).seg);
      }}
      onPointerUp={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? Math.ceil(total / 50) : 1;
        if (e.key === "ArrowRight") narrator.seek(current + step);
        else if (e.key === "ArrowLeft") narrator.seek(current - step);
        else if (e.key === "Home") narrator.seek(0);
        else if (e.key === "End") narrator.seek(total);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="absolute inset-x-0 top-[6px] h-[2px] bg-foreground/10 transition-[height,top] group-hover:top-[5px] group-hover:h-1 group-focus-visible:top-[5px] group-focus-visible:h-1">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
        {index.chapterStart.map((s, i) =>
          s > 0 ? (
            <span key={i} className="absolute top-0 h-full w-[2px] bg-card" style={{ left: `${(s / total) * 100}%` }} aria-hidden="true" />
          ) : null,
        )}
      </div>
      <span
        className="absolute top-[3px] size-2 -translate-x-1/2 rounded-full bg-primary opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        style={{ left: `${pct}%` }}
        aria-hidden="true"
      />
      {hover && hoverChapter && (
        <div
          className="pointer-events-none absolute bottom-4 max-w-64 -translate-x-1/2 truncate rounded-md bg-foreground px-2 py-1 text-xs text-background shadow-md"
          style={{ left: Math.min(Math.max(hover.x, 80), hover.width - 80) }}
        >
          {hoverChapter.title}
        </div>
      )}
    </div>
  );
}
