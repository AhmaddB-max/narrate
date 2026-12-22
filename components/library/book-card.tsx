"use client";

import { isNativeApp } from "@/lib/platform/native";
import { useState } from "react";
import { CircleCheckIcon, EllipsisIcon, FilePenLineIcon, FolderDownIcon, PlayIcon, SendIcon, Trash2Icon, ZapIcon } from "lucide-react";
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
import { hrefFor, navigate } from "@/lib/router";
import { useSettingsStore } from "@/lib/store/settings-store";
import { DEFAULT_KOKORO_VOICE } from "@/lib/tts/kokoro/voices";
import { sendToIPhone } from "@/lib/tts/native/book-package";

export function BookCard({ book, progress, onDelete, onMac = false }: { book: BookMeta; progress?: BookProgress; onDelete: () => void; onMac?: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const voice = useSettingsStore((s) => s.voices.kokoro) ?? DEFAULT_KOKORO_VOICE;
  // Imported from the Mac with every sentence narrated (in the voice in use).
  const ready = book.prepared?.voice === voice;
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
          {ready && (
            <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-primary">
              <CircleCheckIcon className="size-3" aria-hidden="true" />
              Ready to listen offline
            </p>
          )}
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
            {onMac && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => navigate({ name: "book", id: book.id }, { prepare: true })}>
                  <ZapIcon /> Prepare whole book now
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void sendToIPhone(book.id, null, "share")}>
                  <SendIcon /> Send to iPhone
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void sendToIPhone(book.id, null, "save")}>
                  <FolderDownIcon /> Save to a folder…
                </DropdownMenuItem>
              </>
            )}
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
            The cleaned text, your place and your bookmarks are deleted from this {isNativeApp() ? "device" : "browser"}. Your original PDF isn&apos;t affected.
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
