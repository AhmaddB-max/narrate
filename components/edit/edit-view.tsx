"use client";

import { useState } from "react";
import { hrefFor, takeIntent } from "@/lib/router";
import { ArrowLeftIcon, ChevronDownIcon, CombineIcon, HeadphonesIcon, InfoIcon, LoaderCircleIcon, CheckIcon, Trash2Icon } from "lucide-react";
import { BookCover } from "@/components/library/book-cover";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip } from "@/components/ui/tooltip";
import { useBook } from "@/hooks/use-book";
import { useHydrated } from "@/hooks/use-hydrated";
import { bookWordCount, formatDuration, WORDS_PER_MINUTE } from "@/lib/text/narration";
import { countWords } from "@/lib/text/sentences";
import { cn } from "@/lib/utils";
import type { Block, Book, Chapter, CleaningReport } from "@/types/book";

const REMOVED_LABELS: Array<[keyof CleaningReport, string, string]> = [
  ["pageNumbers", "page number", "page numbers"],
  ["runningHeaders", "running header or footer", "running headers and footers"],
  ["footnotes", "footnote", "footnotes"],
  ["citations", "citation", "citations"],
  ["superscripts", "footnote marker", "footnote markers"],
  ["links", "link", "links and DOIs"],
  ["captions", "figure or table caption", "figure and table captions"],
  ["tableRows", "table row", "table rows"],
  ["watermarks", "watermark", "watermarks or stamps"],
  ["fragments", "stray fragment", "stray fragments"],
];

export function EditView({ id }: { id: string }) {
  const hydrated = useHydrated();
  const [isNew] = useState(() => takeIntent().isNew === true);
  const { book, status, updateBook, saving } = useBook(id);
  const [openChapter, setOpenChapter] = useState<string | null>(null);

  if (!hydrated || status === "loading") return <div className="min-h-dvh" aria-busy="true" />;
  if (!book) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 text-center">
        <p className="font-serif text-2xl">This book isn&apos;t in your library</p>
        <Button asChild variant="outline">
          <a href="#">Go to your library</a>
        </Button>
      </div>
    );
  }

  const words = bookWordCount(book);
  const removed = REMOVED_LABELS.filter(([k]) => (book.report[k] as number) > 0);
  const setChapter = (ci: number, patch: Partial<Chapter>) =>
    updateBook((b) => ({ ...b, chapters: b.chapters.map((c, i) => (i === ci ? { ...c, ...patch } : c)) }));

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur-xl sm:px-4">
        <Tooltip label="Library">
          <Button variant="quiet" size="icon" asChild>
            <a href="#" aria-label="Back to library">
              <ArrowLeftIcon />
            </a>
          </Button>
        </Tooltip>
        <h1 className="flex-1 truncate text-sm font-medium">Review text</h1>
        <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex" aria-live="polite">
          {saving === "saving" && (
            <>
              <LoaderCircleIcon className="size-3.5 animate-spin" /> Saving
            </>
          )}
          {saving === "saved" && (
            <>
              <CheckIcon className="size-3.5" /> Changes saved
            </>
          )}
        </span>
        <ThemeToggle />
        <Button asChild size="sm" className="ml-1">
          <a href={hrefFor({ name: "book", id: id })}>
            <HeadphonesIcon />
            Start listening
          </a>
        </Button>
      </header>

      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-10 sm:px-8 lg:grid-cols-[19rem_1fr] lg:gap-14">
        {/* Summary */}
        <aside className="space-y-8 lg:sticky lg:top-24 lg:self-start">
          <div className="flex gap-4">
            <BookCover title={book.title} seed={book.id} size="sm" className="w-20 shrink-0" />
            <div className="min-w-0 space-y-2">
              <label className="block">
                <span className="sr-only">Title</span>
                <Input value={book.title} onChange={(e) => updateBook((b) => ({ ...b, title: e.target.value }))} className="font-serif text-[15px] font-medium" aria-label="Title" />
              </label>
              <label className="block">
                <span className="sr-only">Author</span>
                <Input
                  value={book.author ?? ""}
                  placeholder="Author"
                  onChange={(e) => updateBook((b) => ({ ...b, author: e.target.value || undefined }))}
                  aria-label="Author"
                />
              </label>
            </div>
          </div>

          <dl className="grid grid-cols-3 gap-3 border-y py-4 text-center">
            <Stat label="pages" value={book.pageCount.toLocaleString()} />
            <Stat label="words" value={words >= 10000 ? `${Math.round(words / 1000)}k` : words.toLocaleString()} />
            <Stat label="to listen" value={formatDuration(words / WORDS_PER_MINUTE)} />
          </dl>

          <section>
            <h2 className="text-sm font-medium">Removed before narration</h2>
            {removed.length === 0 && book.report.skippedPages.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">Nothing needed removing. This PDF was already clean.</p>
            ) : (
              <ul className="mt-3 space-y-1.5 text-sm">
                {removed.map(([k, one, many]) => {
                  const n = book.report[k] as number;
                  return (
                    <li key={k} className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{n === 1 ? one : many}</span>
                      <span className="tabular-nums">{n.toLocaleString()}</span>
                    </li>
                  );
                })}
                {book.report.skippedPages.map((r) => (
                  <li key={`${r.from}-${r.reason}`} className="flex justify-between gap-3">
                    <span className="text-muted-foreground">{r.reason}</span>
                    <span className="tabular-nums">{r.from === r.to ? `p. ${r.from}` : `pp. ${r.from}–${r.to}`}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {book.warnings.length > 0 && (
            <section className="space-y-2">
              {book.warnings.map((w) => (
                <p key={w} className="flex gap-2 rounded-lg bg-muted px-3 py-2.5 text-[13px] leading-relaxed text-muted-foreground">
                  <InfoIcon className="mt-0.5 size-3.5 shrink-0" />
                  {w}
                </p>
              ))}
            </section>
          )}
        </aside>

        {/* Chapters */}
        <section aria-labelledby="chapters-heading">
          {isNew && (
            <div className="mb-8 rounded-xl border bg-card p-5">
              <p className="font-serif text-lg">Your book is ready.</p>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                Check that chapters begin where they should and switch on anything that was skipped. Click any paragraph to fix it. Changes
                save as you go.
              </p>
            </div>
          )}
          <div className="mb-4 flex items-baseline justify-between">
            <h2 id="chapters-heading" className="font-serif text-2xl font-medium tracking-tight">
              Chapters
            </h2>
            <span className="text-sm text-muted-foreground">
              {book.chapters.filter((c) => c.included).length} of {book.chapters.length} narrated
            </span>
          </div>
          <ol className="divide-y rounded-xl border bg-card">
            {book.chapters.map((c, ci) => (
              <ChapterRow
                key={c.id}
                chapter={c}
                open={openChapter === c.id}
                onToggleOpen={() => setOpenChapter((o) => (o === c.id ? null : c.id))}
                onChange={(patch) => setChapter(ci, patch)}
                onBlocks={(fn) => updateBook((b) => editBlocks(b, ci, fn))}
              />
            ))}
          </ol>
          {book.chapters.length === 0 && (
            <p className="rounded-xl border bg-card p-8 text-center text-muted-foreground">No readable text was found in this PDF.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function editBlocks(b: Book, ci: number, fn: (blocks: Block[]) => Block[]): Book {
  return { ...b, chapters: b.chapters.map((c, i) => (i === ci ? { ...c, blocks: fn(c.blocks) } : c)) };
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dd className="font-serif text-lg font-medium tabular-nums">{value}</dd>
      <dt className="text-xs text-muted-foreground">{label}</dt>
    </div>
  );
}

function ChapterRow({
  chapter,
  open,
  onToggleOpen,
  onChange,
  onBlocks,
}: {
  chapter: Chapter;
  open: boolean;
  onToggleOpen: () => void;
  onChange: (patch: Partial<Chapter>) => void;
  onBlocks: (fn: (blocks: Block[]) => Block[]) => void;
}) {
  const words = chapter.blocks.reduce((n, b) => n + countWords(b.text), 0);
  const panelId = `chapter-${chapter.id}`;
  return (
    <li>
      <div className="flex items-center gap-3 px-4 py-3">
        <Tooltip label={chapter.included ? "Narrated" : "Skipped"}>
          <span>
            <Switch checked={chapter.included} onCheckedChange={(v) => onChange({ included: v })} aria-label={`Narrate ${chapter.title}`} />
          </span>
        </Tooltip>
        <Input
          value={chapter.title}
          onChange={(e) => onChange({ title: e.target.value })}
          className={cn("h-8 flex-1 border-transparent bg-transparent px-2 font-serif text-[15px] hover:border-input", !chapter.included && "text-muted-foreground")}
          aria-label="Chapter title"
        />
        <span className="hidden w-32 text-right text-xs text-muted-foreground sm:block">
          {!chapter.included && chapter.excludedReason ? chapter.excludedReason : `${words.toLocaleString()} words`}
        </span>
        <Button variant="quiet" size="icon-sm" onClick={onToggleOpen} aria-expanded={open} aria-controls={panelId} aria-label={open ? "Hide text" : "Show text"}>
          <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
        </Button>
      </div>
      {open && (
        <div id={panelId} className="border-t bg-background/50 px-4 py-4 sm:px-14">
          <ol className="space-y-1">
            {chapter.blocks.map((block, bi) => (
              <BlockEditor
                key={block.id}
                block={block}
                isLast={bi === chapter.blocks.length - 1}
                onChange={(text) => onBlocks((bs) => bs.map((b) => (b.id === block.id ? { ...b, text } : b)))}
                onDelete={() => onBlocks((bs) => bs.filter((b) => b.id !== block.id))}
                onJoinNext={() =>
                  onBlocks((bs) => {
                    const i = bs.findIndex((b) => b.id === block.id);
                    if (i < 0 || i === bs.length - 1) return bs;
                    const joined = { ...bs[i], text: `${bs[i].text.replace(/-$/, "")}${/-$/.test(bs[i].text) ? "" : " "}${bs[i + 1].text}` };
                    return [...bs.slice(0, i), joined, ...bs.slice(i + 2)];
                  })
                }
              />
            ))}
          </ol>
        </div>
      )}
    </li>
  );
}

function BlockEditor({
  block,
  isLast,
  onChange,
  onDelete,
  onJoinNext,
}: {
  block: Block;
  isLast: boolean;
  onChange: (text: string) => void;
  onDelete: () => void;
  onJoinNext: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="group relative rounded-md">
      {editing ? (
        <Textarea
          autoFocus
          defaultValue={block.text}
          className="font-serif text-[15px] leading-relaxed"
          onBlur={(e) => {
            const t = e.target.value.trim();
            if (t && t !== block.text) onChange(t);
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setEditing(false);
          }}
          aria-label="Edit paragraph"
        />
      ) : (
        <button
          onClick={() => setEditing(true)}
          className={cn(
            "block w-full rounded-md px-3 py-2 pr-20 text-left font-serif leading-relaxed transition-colors hover:bg-accent",
            block.kind === "heading" ? "text-[16px] font-semibold" : "text-[15px]",
          )}
        >
          {block.text}
          <span className="mt-0.5 block font-sans text-[11px] text-muted-foreground">p. {block.page}</span>
        </button>
      )}
      {!editing && (
        <div className="absolute top-1.5 right-1.5 flex opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {!isLast && (
            <Tooltip label="Join with next paragraph">
              <Button variant="quiet" size="icon-sm" onClick={onJoinNext} aria-label="Join with next paragraph">
                <CombineIcon />
              </Button>
            </Tooltip>
          )}
          <Tooltip label="Delete">
            <Button variant="quiet" size="icon-sm" onClick={onDelete} aria-label="Delete paragraph">
              <Trash2Icon />
            </Button>
          </Tooltip>
        </div>
      )}
    </li>
  );
}
