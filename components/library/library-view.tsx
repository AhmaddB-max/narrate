"use client";

import { isNativeApp } from "@/lib/platform/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileUpIcon, PackageOpenIcon, PlayIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { toast } from "sonner";
import { Logo } from "@/components/brand/logo";
import { SettingsDialog } from "@/components/settings/settings-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useHydrated } from "@/hooks/use-hydrated";
import { deleteBook } from "@/lib/storage/db";
import { deleteRemoteBook, useSyncStore } from "@/lib/sync/cloud";
import { deleteBookClips } from "@/lib/tts/kokoro/clip-cache";
import { nativeNarration } from "@/lib/tts/native/driver";
import { importBookFile, useCanImport, useOnMac } from "@/lib/tts/native/book-package";
import { useLibraryStore } from "@/lib/store/library-store";
import { useProgressStore } from "@/lib/store/progress-store";
import { formatDuration, WORDS_PER_MINUTE } from "@/lib/text/narration";
import { cn } from "@/lib/utils";
import { BookCard } from "./book-card";
import { BookCover } from "./book-cover";
import { DemoPassage } from "./demo-passage";
import { InstallAppButton, SyncBadge } from "./platform-badges";
import { ProcessingDialog } from "./processing-dialog";
import { useBookImport } from "./use-book-import";
import { hrefFor, withIntent } from "@/lib/router";

export function LibraryView() {
  const hydrated = useHydrated();
  const books = useLibraryStore((s) => s.books);
  const removeMeta = useLibraryStore((s) => s.remove);
  const progress = useProgressStore((s) => s.progress);
  const lastOpened = useProgressStore((s) => s.lastOpened);
  const forget = useProgressStore((s) => s.forgetBook);
  const { state, importFile, runOcr, cancel } = useBookImport();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const syncing = useSyncStore((s) => s.status === "synced" || s.status === "syncing");
  // iPhone app: books prepared on the Mac arrive as .narratebook files.
  const canImport = useCanImport();
  const onMac = useOnMac();
  const importButton = canImport && !onMac;

  const choose = useCallback(() => inputRef.current?.click(), []);

  // Drop a PDF anywhere on the page.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 1) toast.message("One book at a time", { description: `Opening ${files[0].name}.` });
      importFile(files[0]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [importFile]);

  const remove = async (id: string, title: string) => {
    await deleteBook(id).catch(() => {});
    removeMeta(id);
    void deleteRemoteBook(id);
    void deleteBookClips(id);
    nativeNarration.deleteBook(id);
    forget(id);
    toast.success(`Removed “${title}”`);
  };

  const resume = hydrated ? books.find((b) => b.id === lastOpened && (progress[b.id]?.percent ?? 0) < 0.99) : undefined;
  const empty = hydrated && books.length === 0;

  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 sm:px-8">
        <Logo />
        <div className="flex items-center gap-1">
          <InstallAppButton />
          <SyncBadge />
          <Tooltip label="Settings">
            <Button variant="quiet" size="icon" onClick={() => setSettingsOpen(true)} aria-label="Settings">
              <Settings2Icon />
            </Button>
          </Tooltip>
          <ThemeToggle />
        </div>
      </header>

      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          importFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />

      <main className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
        {!hydrated && <div className="h-[60vh]" aria-busy="true" />}

        {empty && (
          <section className="grid items-center gap-12 pt-10 pb-16 md:grid-cols-[1.05fr_1fr] md:gap-16 md:pt-20">
            <div className="max-w-xl">
              <h1 className="font-serif text-[clamp(2.25rem,4.6vw,3.4rem)] leading-[1.08] font-medium tracking-[-0.015em] text-balance">
                Listen to any PDF the way you&apos;d listen to an audiobook.
              </h1>
              <p className="mt-6 max-w-[34rem] text-[17px] leading-relaxed text-muted-foreground">
                Narrate reads the book, not the page. Page numbers, running heads, footnotes, citations and the index are taken out
                before a word is spoken, and the sentence being read is highlighted as you go.
              </p>
              <div className="mt-9 flex flex-wrap items-center gap-x-4 gap-y-3">
                <Button size="lg" onClick={choose}>
                  <FileUpIcon />
                  Choose a PDF
                </Button>
                <span className="text-sm text-muted-foreground pointer-coarse:hidden">or drop one anywhere on this page</span>
                {importButton && (
                  <Button size="lg" variant="outline" onClick={() => void importBookFile()}>
                    <PackageOpenIcon />
                    Import book
                  </Button>
                )}
              </div>
            </div>
            <DemoPassage />
          </section>
        )}

        {hydrated && !empty && (
          <>
            {resume && (
              <section className="pt-6 pb-12" aria-labelledby="resume-heading">
                <h2 id="resume-heading" className="mb-4 text-sm font-medium text-muted-foreground">
                  Pick up where you left off
                </h2>
                <ResumeCard
                  id={resume.id}
                  title={resume.title}
                  author={resume.author}
                  percent={progress[resume.id]?.percent ?? 0}
                  chapter={progress[resume.id]?.chapterTitle}
                  wordCount={resume.wordCount}
                />
              </section>
            )}

            <section aria-labelledby="library-heading" className={cn(!resume && "pt-8")}>
              <div className="mb-8 flex items-end justify-between gap-4 border-b pb-4">
                <h2 id="library-heading" className="font-serif text-2xl font-medium tracking-tight">
                  Library
                  <span className="ml-2 font-sans text-sm font-normal text-muted-foreground tabular-nums">{books.length}</span>
                </h2>
                <div className="flex items-center gap-2">
                  {importButton && (
                    <Button variant="quiet" size="sm" onClick={() => void importBookFile()}>
                      <PackageOpenIcon />
                      Import book
                    </Button>
                  )}
                  <Button variant="outline" size="sm" onClick={choose}>
                    <PlusIcon />
                    Add a PDF
                  </Button>
                </div>
              </div>
              <ul className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {books.map((b) => (
                  <li key={b.id}>
                    <BookCard book={b} progress={progress[b.id]} onDelete={() => void remove(b.id, b.title)} onMac={onMac} />
                  </li>
                ))}
              </ul>
              <p className="mt-16 text-center text-[13px] text-muted-foreground">
                {syncing ? "Your library syncs to your Claude account, so it's on every device you sign in on." : isNativeApp() ? "Your books stay on this device." : "Books are stored in this browser only."}
                <span className="pointer-coarse:hidden"> Drop another PDF anywhere to add it.</span>
              </p>
            </section>
          </>
        )}
      </main>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-primary/50 px-16 py-12 text-center">
            <FileUpIcon className="size-8 text-primary" />
            <p className="font-serif text-xl">Drop to add to your library</p>
          </div>
        </div>
      )}

      <ProcessingDialog
        state={state}
        onCancel={cancel}
        onRunOcr={runOcr}
        onChooseAnother={() => {
          cancel();
          setTimeout(choose, 50);
        }}
      />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  );
}

function ResumeCard({
  id,
  title,
  author,
  percent,
  chapter,
  wordCount,
}: {
  id: string;
  title: string;
  author?: string;
  percent: number;
  chapter?: string;
  wordCount: number;
}) {
  const left = formatDuration(((1 - percent) * wordCount) / WORDS_PER_MINUTE);
  return (
    <div className="flex items-center gap-5 rounded-xl border bg-card p-4 pr-5 sm:gap-6">
      <BookCover title={title} seed={id} size="sm" className="w-14 shrink-0 sm:w-16" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-serif text-lg leading-tight font-medium">{title}</p>
        <p className="mt-1 truncate text-sm text-muted-foreground">{chapter ?? author ?? "Ready to resume"}</p>
        <div className="mt-3 flex max-w-md items-center gap-3">
          <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-foreground/10">
            <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round(percent * 100)}%` }} />
          </div>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{left} left</span>
        </div>
      </div>
      <Button asChild className="shrink-0 rounded-full">
        <a href={hrefFor({ name: "book", id: id })} onClick={withIntent({ play: true })}>
          <PlayIcon className="fill-current" />
          <span className="hidden sm:inline">Resume</span>
        </a>
      </Button>
    </div>
  );
}
