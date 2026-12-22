"use client";

import { create } from "zustand";
import { toast } from "sonner";
import { logDiag } from "@/lib/diagnostics";
import { isNativeApp } from "@/lib/platform/native";
import { navigate } from "@/lib/router";
import { loadBook, saveBook } from "@/lib/storage/db";
import { useLibraryStore } from "@/lib/store/library-store";
import { useProgressStore } from "@/lib/store/progress-store";
import { usePronunciationStore } from "@/lib/store/pronunciation-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import { wordKey, type Pronunciation } from "@/lib/text/pronounce";
import type { Book, Bookmark, BookProgress } from "@/types/book";
import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from "../kokoro/voices";
import { NARRATION_VERSION } from "./speech";
import { NarrateAudio, type NativeExportResult, type NativePendingImport, type NativePlatformInfo } from "./bridge";

/**
 * "Prepare on the Mac, send to the iPhone" (iPhone app only; the Swift side is
 * BookPackage.swift). The Mac runs the same app at full speed, writes the
 * prepared book as one `<Title>.narratebook` file and hands it to the share
 * sheet (AirDrop, Save to Files); the iPhone imports it and plays it with no
 * generating at all.
 *
 * The file carries the book as stored here, every sentence's audio and word
 * timings, the book's plan (how it is spoken, so the iPhone needn't work that
 * out), and these extras: your place and bookmarks, and your pronunciations
 * (the stored audio is keyed by its sounds, so the iPhone needs the same
 * pronunciations to find it).
 *
 * Native-only: the web version stores its narration differently (MP3 in the
 * browser's storage) and can't read or write these files.
 */

export interface PackageExtras {
  v: 1;
  progress?: BookProgress;
  bookmarks?: Bookmark[];
  stateUpdatedAt?: number;
  pronunciations?: Pronunciation[];
  /** Version of the rules that turn text into sound (./speech.ts); another one may sound, and be stored, differently. */
  narrationVersion?: string;
}

interface PackageState {
  /** Unknown until the app answers (and outside the app). */
  platform: NativePlatformInfo | null;
  exporting: { bookId: string; done: number; total: number } | null;
  lastExport: (NativeExportResult & { bookId: string; at: number }) | null;
  importing: { name: string; done: number; total: number } | null;
}

export const usePackageStore = create<PackageState>(() => ({ platform: null, exporting: null, lastExport: null, importing: null }));

const IMPORT_TOAST = "narrate-import";
let started = false;

/** Listen for books arriving (AirDrop, "Open in Narrate", Import book) and learn where the app runs. Once, app only. */
export function startBookPackages() {
  if (started || !isNativeApp()) return;
  started = true;
  NarrateAudio.platformInfo()
    .then((platform) => usePackageStore.setState({ platform }))
    // An app build from before this feature: no Mac actions, no import.
    .catch(() => usePackageStore.setState({ platform: { onMac: false, appVersion: "", packageFormat: 0 } }));
  void NarrateAudio.addListener("export", (e) =>
    usePackageStore.setState((s) => (s.exporting ? { exporting: { ...s.exporting, done: e.done, total: e.total } } : {})),
  );
  void NarrateAudio.addListener("import", (e) => {
    const name = e.name ?? "book";
    usePackageStore.setState({ importing: { name, done: e.done, total: e.total } });
    const pct = e.total ? Math.round((e.done / e.total) * 100) : 0;
    toast.loading(`Importing ${name.replace(/\.narratebook$/i, "")}`, { id: IMPORT_TOAST, description: e.total ? `${pct}%` : "Opening the file…" });
  });
  void NarrateAudio.addListener("imported", () => void claimImportedBooks());
  void NarrateAudio.addListener("importFailed", (e) => {
    usePackageStore.setState({ importing: null });
    toast.error("Couldn't import this book", { id: IMPORT_TOAST, description: e.message });
  });
  // A book that arrived while the page wasn't listening (e.g. AirDrop opened the app).
  void claimImportedBooks();
}

export function useOnMac(): boolean {
  return usePackageStore((s) => s.platform?.onMac ?? false);
}

export function useCanImport(): boolean {
  return usePackageStore((s) => (s.platform?.packageFormat ?? 0) > 0);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

export function voiceName(id: string): string {
  return KOKORO_VOICES.find((v) => v.id === id)?.name ?? id;
}

// ── Export (the Mac) ─────────────────────────────────────────────────────────

/** Write the book's .narratebook file. Null (with a message shown) if it couldn't. */
export async function exportBookFile(bookId: string): Promise<NativeExportResult | null> {
  const book = await loadBook(bookId);
  if (!book) {
    toast.error("Couldn't find this book", { description: "Open it from the library and try again." });
    return null;
  }
  const voice = useSettingsStore.getState().voices.kokoro ?? DEFAULT_KOKORO_VOICE;
  const p = useProgressStore.getState();
  const extras: PackageExtras = {
    v: 1,
    progress: p.progress[bookId],
    bookmarks: p.bookmarks[bookId],
    stateUpdatedAt: p.stateUpdatedAt[bookId],
    pronunciations: usePronunciationStore.getState().entries,
    narrationVersion: NARRATION_VERSION,
  };
  usePackageStore.setState({ exporting: { bookId, done: 0, total: 0 } });
  try {
    const result = await NarrateAudio.exportBook({
      bookId,
      voice,
      title: book.title,
      author: book.author,
      book: JSON.stringify(book),
      extras: JSON.stringify(extras),
    });
    usePackageStore.setState({ lastExport: { ...result, bookId, at: Date.now() } });
    logDiag("export", undefined, { clips: result.clips, bytes: result.bytes, prepared: result.prepared, sentences: result.sentences });
    return result;
  } catch (err) {
    toast.error("Couldn't make the book file", { description: message(err) });
    return null;
  } finally {
    usePackageStore.setState({ exporting: null });
  }
}

type Anchor = { x: number; y: number; width: number; height: number };

function anchorOf(el?: Element | null): Anchor | undefined {
  const r = el?.getBoundingClientRect();
  return r ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined;
}

/** Hand a written file to the share sheet ("share": AirDrop, Save to Files…) or the save panel ("save"). */
export async function shareBookFile(result: NativeExportResult, mode: "share" | "save", from?: Element | null) {
  try {
    const r = await NarrateAudio.shareExport({ path: result.path, mode, anchor: anchorOf(from) });
    if (r.completed && mode === "save") toast.success(`Saved ${result.name}`, { description: "Open it on your iPhone from the Files app, then tap it." });
    return r.completed;
  } catch (err) {
    toast.error(mode === "save" ? "Couldn't save the book file" : "Couldn't share the book file", { description: message(err) });
    return false;
  }
}

/** "Send to iPhone": write the file (or reuse the one just written) and open the share sheet. */
export async function sendToIPhone(bookId: string, from?: Element | null, mode: "share" | "save" = "share") {
  const last = usePackageStore.getState().lastExport;
  // The file just made for this book is reused for a minute (e.g. "Save to a folder" after AirDrop).
  const fresh = last && last.bookId === bookId && Date.now() - last.at < 60_000 ? last : await exportBookFile(bookId);
  if (!fresh) return false;
  return shareBookFile(fresh, mode, from);
}

// ── Import (the iPhone) ──────────────────────────────────────────────────────

/** "Import book": pick a .narratebook file and add it to the library. */
export async function importBookFile() {
  try {
    const r = await NarrateAudio.importBook();
    if ("cancelled" in r) return;
    await claimImportedBooks();
  } catch (err) {
    usePackageStore.setState({ importing: null });
    toast.error("Couldn't import this book", { id: IMPORT_TOAST, description: message(err) });
  }
}

let claiming: Promise<void> = Promise.resolve();

/** Add every book the native side has unpacked to the library (one pass at a time). */
export function claimImportedBooks(): Promise<void> {
  claiming = claiming.then(claimOnce, claimOnce);
  return claiming;
}

async function claimOnce() {
  let books: NativePendingImport[] = [];
  try {
    books = (await NarrateAudio.takeImportedBooks()).books ?? [];
  } catch {
    return; // an app build without import
  }
  for (const pending of books) {
    try {
      await addImported(pending);
      await NarrateAudio.finishImport({ bookId: pending.bookId });
    } catch (err) {
      logDiag("error", `Import: ${message(err)}`);
      toast.error("Couldn't add the imported book", { id: IMPORT_TOAST, description: message(err) });
    }
  }
  if (books.length) usePackageStore.setState({ importing: null });
}

function parse<T>(json: string): T | null {
  try {
    return json ? (JSON.parse(json) as T) : null;
  } catch {
    return null;
  }
}

function isBook(b: unknown, id: string): b is Book {
  const x = b as Partial<Book> | null;
  return Boolean(
    x && x.id === id && /^[A-Za-z0-9-]+$/.test(id) && typeof x.title === "string" && Array.isArray(x.chapters) && x.chapters.every((c) => Array.isArray(c?.blocks)),
  );
}

async function addImported(p: NativePendingImport) {
  const book = parse<unknown>(p.book);
  if (!isBook(book, p.bookId)) throw new Error("The text in this book file is damaged. Send it again.");
  const extras = parse<PackageExtras>(p.extras);
  const library = useLibraryStore.getState();
  const had = library.books.some((b) => b.id === book.id);
  await saveBook(book);
  library.upsertFromBook(book);
  library.markPrepared(book.id, p.voice);

  // Your place and bookmarks come along, unless this iPhone already has its own.
  const progress = useProgressStore.getState();
  if (extras && !progress.progress[book.id] && (extras.progress || extras.bookmarks?.length)) {
    progress.applyRemoteState(book.id, extras.progress, extras.bookmarks ?? [], extras.stateUpdatedAt ?? Date.now());
  }

  // The stored audio is keyed by its sounds: add the Mac's pronunciations this iPhone doesn't have.
  const pron = usePronunciationStore.getState();
  let added = 0;
  for (const e of extras?.pronunciations ?? []) {
    if (!e?.word || !e.say || pron.entries.some((x) => wordKey(x.word) === wordKey(e.word))) continue;
    usePronunciationStore.getState().save(e.word, e.say);
    added++;
  }

  // The narration is in the voice it was prepared with: use that voice.
  const settings = useSettingsStore.getState();
  const current = settings.voices.kokoro ?? DEFAULT_KOKORO_VOICE;
  const switched = current !== p.voice;
  if (switched) settings.setVoice("kokoro", p.voice);

  const notes = [
    `${p.clips.toLocaleString()} sentences in ${voiceName(p.voice)}'s voice${switched ? " (now your narrator voice)" : ""}, ${formatBytes(p.bytes)}.`,
    added ? `${added} pronunciation${added === 1 ? "" : "s"} from your Mac added.` : "",
    extras && extras.narrationVersion !== NARRATION_VERSION ? "Made with another version of Narrate: a few sentences may be prepared again here." : "",
  ].filter(Boolean);
  logDiag("import", undefined, { clips: p.clips, bytes: p.bytes, voice: p.voice, replaced: had, pronunciations: added });
  toast.success(`“${book.title}” is ready to listen offline`, {
    id: IMPORT_TOAST,
    description: notes.join(" "),
    action: { label: "Open", onClick: () => navigate({ name: "book", id: book.id }) },
    duration: 8000,
  });
}
