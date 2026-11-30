"use client";

import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { processPdf, ScannedPdfError } from "@/lib/pdf/process";
import type { ProgressUpdate } from "@/lib/pdf/types";
import { saveBook } from "@/lib/storage/db";
import { useLibraryStore } from "@/lib/store/library-store";
import { navigate } from "@/lib/router";
import { pushBook } from "@/lib/sync/cloud";

export type ImportState =
  | { status: "idle" }
  | { status: "working"; file: File; update: ProgressUpdate; ocr: boolean }
  | { status: "scanned"; file: File; pageCount: number }
  | { status: "error"; file: File; message: string };

/** Drives a PDF through processing → storage → review page, with cancel and OCR retry. */
export function useBookImport() {
  const [state, setState] = useState<ImportState>({ status: "idle" });
  const abortRef = useRef<AbortController | null>(null);
  const upsert = useLibraryStore((s) => s.upsertFromBook);

  const run = useCallback(
    async (file: File, ocr = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setState({ status: "working", file, ocr, update: { phase: "reading", progress: 0 } });
      try {
        const book = await processPdf(file, {
          ocr,
          signal: controller.signal,
          onProgress: (update) => {
            if (!controller.signal.aborted) setState({ status: "working", file, ocr, update });
          },
        });
        setState({ status: "working", file, ocr, update: { phase: "saving", progress: 0.98 } });
        await saveBook(book);
        upsert(book);
        setState({ status: "idle" });
        void pushBook(book);
        navigate({ name: "edit", id: book.id }, { isNew: true });
      } catch (err) {
        if (controller.signal.aborted || (err as { name?: string })?.name === "AbortError") {
          setState({ status: "idle" });
          return;
        }
        if (err instanceof ScannedPdfError) {
          setState({ status: "scanned", file, pageCount: err.pageCount });
          return;
        }
        console.error(err);
        setState({ status: "error", file, message: err instanceof Error ? err.message : "Something went wrong while reading this PDF." });
      }
    },
    [upsert],
  );

  const importFile = useCallback(
    (file: File | undefined | null) => {
      if (!file) return;
      if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
        toast.error("That isn't a PDF", { description: `${file.name} can't be opened. Choose a file ending in .pdf.` });
        return;
      }
      void run(file);
    },
    [run],
  );

  const runOcr = useCallback(() => {
    if (state.status === "scanned") void run(state.file, true);
  }, [run, state]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    setState({ status: "idle" });
  }, []);

  return { state, importFile, runOcr, cancel };
}
