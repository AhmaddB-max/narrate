"use client";

import { BookmarkIcon, ListIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { NarrationIndex } from "@/lib/text/narration";
import { cn, timeAgo } from "@/lib/utils";
import type { Book, Bookmark } from "@/types/book";

export function ContentsPanel({
  book,
  index,
  currentChapter,
  viewChapter,
  chapterProgress,
  bookmarks,
  onSelectChapter,
  onSelectBookmark,
  onRemoveBookmark,
}: {
  book: Book;
  index: NarrationIndex;
  currentChapter: number;
  viewChapter: number;
  /** 0–1 per chapter */
  chapterProgress: (chapterIndex: number) => number;
  bookmarks: Bookmark[];
  onSelectChapter: (i: number) => void;
  onSelectBookmark: (b: Bookmark) => void;
  onRemoveBookmark: (b: Bookmark) => void;
}) {
  return (
    <Tabs defaultValue="contents" className="flex h-full flex-col">
      <div className="px-4 pt-4 pb-2">
        <TabsList className="w-full">
          <TabsTrigger value="contents">
            <ListIcon /> Contents
          </TabsTrigger>
          <TabsTrigger value="bookmarks">
            <BookmarkIcon /> Bookmarks
            {bookmarks.length > 0 && <span className="text-[11px] text-muted-foreground tabular-nums">{bookmarks.length}</span>}
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="contents" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        <nav aria-label="Chapters">
          <ol>
            {book.chapters.map((c, i) => {
              const narrated = index.chapterStart[i] >= 0;
              const p = narrated ? chapterProgress(i) : 0;
              return (
                <li key={c.id}>
                  <button
                    onClick={() => onSelectChapter(i)}
                    aria-current={viewChapter === i ? "true" : undefined}
                    className={cn(
                      "group flex w-full items-start gap-3 rounded-md px-3 py-2 text-left text-[13.5px] leading-snug transition-colors hover:bg-accent",
                      viewChapter === i && "bg-accent",
                    )}
                  >
                    <span className="relative mt-[5px] flex size-2 shrink-0 items-center justify-center">
                      {currentChapter === i ? (
                        <span className="size-2 rounded-full bg-[var(--highlight-strong)]" aria-label="Now narrating" />
                      ) : (
                        <span className={cn("size-1.5 rounded-full", p >= 0.99 ? "bg-primary" : "bg-foreground/15")} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn("line-clamp-2", !c.included && "text-muted-foreground")}>{c.title}</span>
                      {!c.included && <span className="mt-0.5 block text-[11px] text-muted-foreground">Skipped: {c.excludedReason ?? "excluded"}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      </TabsContent>
      <TabsContent value="bookmarks" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        {bookmarks.length === 0 ? (
          <div className="px-3 py-8 text-center text-sm text-muted-foreground">
            <BookmarkIcon className="mx-auto mb-3 size-5" />
            Press <kbd className="rounded border bg-muted px-1 text-[11px]">B</kbd> while listening to mark the current sentence.
          </div>
        ) : (
          <ul className="space-y-0.5">
            {bookmarks.map((b) => (
              <li key={b.id} className="group relative">
                <button onClick={() => onSelectBookmark(b)} className="w-full rounded-md px-3 py-2.5 pr-9 text-left transition-colors hover:bg-accent">
                  <span className="line-clamp-2 font-serif text-[13.5px] leading-snug">{b.excerpt}</span>
                  <span className="mt-1 block truncate text-[11px] text-muted-foreground">
                    {b.chapterTitle}, {timeAgo(b.createdAt)}
                  </span>
                </button>
                <Button
                  variant="quiet"
                  size="icon-sm"
                  className="absolute top-2 right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                  aria-label="Remove bookmark"
                  onClick={() => onRemoveBookmark(b)}
                >
                  <Trash2Icon />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </TabsContent>
    </Tabs>
  );
}
