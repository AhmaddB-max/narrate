"use client";

import { useState } from "react";
import { EllipsisIcon, FilePenLineIcon, PlayIcon, Trash2Icon } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDuration, WORDS_PER_MINUTE } from "@/lib/text/narration";
import type { BookMeta, BookProgress } from "@/types/book";
import { BookCover } from "./book-cover";
import { hrefFor } from "@/lib/router";

export function BookCard({ book, progress, onDelete }: { book: BookMeta; progress?: BookProgress; onDelete: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const pct = progress ? Math.round(progress.percent * 100) : 0;
  const listenTime = formatDuration(book.wordCount / WORDS_PER_MINUTE);

  return (
    <article className="group relative">
      <a
        href={hrefFor({ name: "book", id: book.id })}
        className="block rounded-[4px] focus-visible:outline-offset-4"
        aria-label={`Open ${book.title}${pct ? `, ${pct}% listened` : ""}`}
      >
        <div className="transition-transform duration-300 ease-[var(--ease-out-quint)] group-hover:-translate-y-1">
          <BookCover title={book.title} author={book.author} seed={book.id} />
        </div>
      </a>
      <div className="mt-3 flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 font-serif text-[15px] leading-snug font-medium text-balance">
            <a href={hrefFor({ name: "book", id: book.id })} className="hover:underline hover:decoration-foreground/30 hover:underline-offset-2" tabIndex={-1}>
              {book.title}
            </a>
          </h3>
          <p className="mt-0.5 truncate text-[13px] text-muted-foreground">{book.author ?? `${listenTime} of listening`}</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="quiet" size="icon-sm" className="-mt-1 -mr-2 opacity-60 group-hover:opacity-100 focus-visible:opacity-100" aria-label={`More actions for ${book.title}`}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem asChild>
              <a href={hrefFor({ name: "book", id: book.id })}>
                <PlayIcon /> {pct > 0 ? "Resume listening" : "Start listening"}
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <a href={hrefFor({ name: "edit", id: book.id })}>
                <FilePenLineIcon /> Review text
              </a>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
              <Trash2Icon /> Remove from library
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="mt-2.5 flex items-center gap-2" aria-hidden={!pct}>
        <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-foreground/10">
          <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
        <span className="w-14 text-right text-[11px] text-muted-foreground tabular-nums">
          {pct === 0 ? "New" : pct >= 99 ? "Finished" : `${pct}%`}
        </span>
      </div>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogTitle>Remove “{book.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            The cleaned text, your place and your bookmarks are deleted from this browser. Your original PDF isn&apos;t affected.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={onDelete}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}
