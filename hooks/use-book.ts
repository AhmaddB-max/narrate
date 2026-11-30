"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { saveBook } from "@/lib/storage/db";
import { loadBookAnywhere, schedulePushBook } from "@/lib/sync/cloud";
import { useLibraryStore } from "@/lib/store/library-store";
import type { Book } from "@/types/book";

type Status = "loading" | "ready" | "missing" | "error";

/** Loads a book from IndexedDB and saves edits back (debounced). */
export function useBook(id: string) {
  const [book, setBookState] = useState<Book | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [saving, setSaving] = useState<"idle" | "saving" | "saved">("idle");
  const upsert = useLibraryStore((s) => s.upsertFromBook);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Book | null>(null);

  useEffect(() => {
    let alive = true;
    loadBookAnywhere(id)
      .then((b) => {
        if (!alive) return;
        if (b) {
          setBookState(b);
          setStatus("ready");
        } else setStatus("missing");
      })
      .catch(() => alive && setStatus("error"));
    return () => {
      alive = false;
    };
  }, [id]);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const b = pending.current;
    if (!b) return;
    pending.current = null;
    await saveBook(b).catch(() => {});
    upsert(b);
    schedulePushBook(b);
    setSaving("saved");
  }, [upsert]);

  // Save anything pending when leaving the page.
  useEffect(() => () => void flush(), [flush]);

  const updateBook = useCallback(
    (updater: (b: Book) => Book, opts: { immediate?: boolean } = {}) => {
      setBookState((prev) => {
        if (!prev) return prev;
        const next = { ...updater(prev), updatedAt: Date.now() };
        pending.current = next;
        return next;
      });
      setSaving("saving");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), opts.immediate ? 0 : 600);
    },
    [flush],
  );

  return { book, status, updateBook, saving, flush };
}
