"use client";

import { create } from "zustand";
import { logDiag } from "@/lib/diagnostics";
import { keepDictionary } from "@/lib/platform/keep-dictionary";
import { usePowerStore, watchBattery } from "@/lib/platform/battery";
import { useSettingsStore } from "@/lib/store/settings-store";
import { registerEnergyProbe } from "../energy";
import { saveHold, type SaveHold } from "../power-policy";
import { clipKeyOf, type Passage } from "../passages";
import type { BookSpeech } from "../speech-plan";
import { clipKey, isStored, keepOnly, knownClips } from "./clip-cache";
import { readAheadSatisfied } from "./continuous";
import { currentStrain, hasForegroundWork, makePassage, PRIORITY, release, useKokoroStore } from "./engine";

/**
 * Saving a book for offline listening: generate and store every passage of the
 * book's regular plan with the chosen voice, in the background, without
 * interrupting what's playing. Progress is counted in sentences.
 *
 * It happens by itself while a book is open and the narrator is loaded
 * ("auto"), starting from where the listener is. It only uses the voice when
 * the player has its read-ahead in hand, so it never delays the sentence
 * that's about to play. The person can pause it per book; that choice is
 * remembered.
 *
 * Generating a whole book is hours of work for the chip, so by default it
 * only happens while the device is charging (Settings → Voice, "Save the
 * whole book in the background"), and it waits while generation is much
 * slower than usual (a warm or busy device). "Save now anyway" in the
 * offline popover saves regardless of the charger.
 */

interface OfflineJob {
  done: number;
  total: number;
  /** Actively saving (false while waiting for the charger, paused, finished or failed). */
  running: boolean;
  voice: string;
  /** Started automatically (vs. "Save whole book"). */
  auto?: boolean;
  /** Why saving is waiting, if it is (a run exists but doesn't use the voice now). */
  held?: SaveHold | null;
  error?: string;
  /** iPhone app on a Mac: "Prepare whole book now" is under way (full speed). */
  preparing?: boolean;
  /** iPhone app: listening time ready from the listener's place on. */
  readySeconds?: number;
  /** iPhone app: hot, so saving goes on slowly. */
  slow?: boolean;
  /** iPhone app: seconds left, from the measured speed. */
  etaSeconds?: number;
}

const PAUSED_KEY = "narrate-autosave-paused";

function readPaused(): Record<string, boolean> {
  try {
    return typeof localStorage !== "undefined" ? (JSON.parse(localStorage.getItem(PAUSED_KEY) ?? "{}") as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export const useOfflineStore = create<{ jobs: Record<string, OfflineJob>; paused: Record<string, boolean> }>(() => ({
  jobs: {},
  paused: readPaused(),
}));

interface Run {
  book: BookSpeech;
  /** Started by itself (vs. "Save whole book"). */
  auto: boolean;
  stop: AbortController;
}
/** Current run per book; a run stops as soon as it's no longer the current one. */
const runs = new Map<string, Run>();
/** Books the person asked to save now ("Save whole book", "Save now anyway"): the charger rule doesn't apply. */
const forced = new Set<string>();

function setJob(bookId: string, patch: Partial<OfflineJob>) {
  useOfflineStore.setState((s) => ({
    jobs: { ...s.jobs, [bookId]: { ...(s.jobs[bookId] ?? { done: 0, total: 0, running: false, voice: "" }), ...patch } },
  }));
}

function setPaused(bookId: string, paused: boolean) {
  const next = { ...useOfflineStore.getState().paused };
  if (paused) next[bookId] = true;
  else delete next[bookId];
  useOfflineStore.setState({ paused: next });
  try {
    localStorage.setItem(PAUSED_KEY, JSON.stringify(next));
  } catch {
    /* not critical */
  }
}

/** All parts of sentence `i` are stored (false too when its text isn't prepared, null when there's nothing to say). */
function sentenceStored(bookId: string, book: BookSpeech, i: number): boolean | null {
  const refs = book.clips(i);
  if (refs && !refs.length) return null;
  return refs?.every((r) => isStored(clipKey(bookId, book.voice, r.key))) ?? false;
}

/** The numbers of the sentences stored, and how many there are to store. The whole book has to be prepared. */
function tally(bookId: string, book: BookSpeech): { stored: Set<number>; total: number } {
  const stored = new Set<number>();
  let total = 0;
  for (let i = 0; i < book.length; i++) {
    const s = sentenceStored(bookId, book, i);
    if (s !== null) total++;
    if (s) stored.add(i);
  }
  return { stored, total };
}

/**
 * How much of a book is already stored for its voice. Prepares the book's text first
 * (in small slices, around `start` first), so it takes a moment for a long book.
 * Then nothing about the plan is unknown any more, and audio that no longer belongs to
 * it (edited text, changed pronunciations) is removed.
 */
export async function measureOffline(bookId: string, book: BookSpeech, start = 0, signal?: AbortSignal) {
  const known = await knownClips();
  if (signal?.aborted) return;
  if (useOfflineStore.getState().jobs[bookId]?.voice !== book.voice) {
    // Until it's counted properly: about one clip per sentence (never quite "all").
    const prefix = clipKey(bookId, book.voice, "");
    let clips = 0;
    for (const k of known) if (k.startsWith(prefix)) clips++;
    if (!runs.has(bookId)) setJob(bookId, { done: Math.min(clips, Math.max(0, book.length - 1)), total: book.length, voice: book.voice, running: false });
  }
  await book.ensureAll(start, undefined, signal);
  if (signal?.aborted) return;
  const { stored, total } = tally(bookId, book);
  const current = useOfflineStore.getState().jobs[bookId];
  if (!current?.running) setJob(bookId, { done: stored.size, total, voice: book.voice, running: false });
  const wanted = new Set<string>();
  for (let i = 0; i < book.length; i++) for (const r of book.clips(i) ?? []) wanted.add(clipKey(bookId, book.voice, r.key));
  const removed = await keepOnly(bookId, book.voice, wanted);
  if (removed) logDiag("audio-tidied", "Removed audio that no longer matches the book", { sentences: removed });
}

/** Every passage of the book, from the one sentence `start` is in, wrapping round. */
function passagesFrom(book: BookSpeech, start: number): Passage[] {
  const all: Passage[] = [];
  for (let i = 0; i < book.length; i = Math.max(i + 1, book.range(i)[1])) all.push(...(book.passages(i) ?? []));
  const first = Math.max(0, all.findIndex((p) => p.sentences[p.sentences.length - 1].index >= start));
  return [...all.slice(first), ...all.slice(0, first)];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Why whole-book saving should wait right now (null: go ahead). */
export function currentSaveHold(bookId: string): SaveHold | null {
  watchBattery();
  return saveHold({
    setting: useSettingsStore.getState().backgroundSave,
    charging: usePowerStore.getState().charging,
    forced: forced.has(bookId),
    strain: currentStrain(),
  });
}

registerEnergyProbe("saving", () => {
  const p = usePowerStore.getState();
  const jobs = useOfflineStore.getState().jobs;
  const live = Object.entries(jobs).find(([id]) => runs.has(id));
  return {
    setting: useSettingsStore.getState().backgroundSave,
    charging: p.charging,
    batteryApi: p.supported,
    book: live ? { running: live[1].running, held: live[1].held ?? null, done: live[1].done, total: live[1].total } : null,
  };
});

/** Wait until saving is allowed and the voice isn't needed for listening. Returns false if this run was stopped meanwhile. */
async function waitForTurn(bookId: string, isCurrent: () => boolean): Promise<boolean> {
  while (isCurrent()) {
    const hold = currentSaveHold(bookId);
    const job = useOfflineStore.getState().jobs[bookId];
    if (hold) {
      if (job?.held !== hold) {
        setJob(bookId, { running: false, held: hold });
        logDiag("autosave-held", hold, { done: job?.done, total: job?.total });
      }
      await sleep(2000);
      continue;
    }
    if (job?.held) {
      setJob(bookId, { running: true, held: null });
      logDiag("autosave-resume", undefined, { done: job.done, total: job.total });
    }
    const loaded = useKokoroStore.getState().status === "ready";
    if (!loaded || (readAheadSatisfied() && !hasForegroundWork())) return true;
    await sleep(500);
  }
  return false;
}

const ownerOf = (bookId: string) => `save:${bookId}`;

export async function saveBookOffline(bookId: string, book: BookSpeech, startAt = 0, opts: { auto?: boolean } = {}) {
  if (runs.has(bookId) || useOfflineStore.getState().jobs[bookId]?.running) return;
  const run: Run = { book, auto: Boolean(opts.auto), stop: new AbortController() };
  runs.set(bookId, run);
  const isCurrent = () => runs.get(bookId) === run;
  const voice = book.voice;
  if (!opts.auto) {
    try {
      await navigator.storage?.persist?.();
    } catch {
      /* best effort: asks the browser not to evict our storage */
    }
  }
  const fail = (e: unknown) => {
    if (!isCurrent() || (e as { name?: string })?.name === "AbortError") return;
    runs.delete(bookId);
    setJob(bookId, { running: false, voice, error: e instanceof Error ? e.message : "Stopped" });
  };
  try {
    await knownClips();
    await book.ensureAll(startAt, undefined, run.stop.signal);
    await keepDictionary(book.accent); // opening the book offline needs it, not just the audio
  } catch (e) {
    return fail(e);
  }
  if (!isCurrent()) return;
  const { stored, total } = tally(bookId, book);
  if (stored.size >= total) {
    runs.delete(bookId);
    setJob(bookId, { running: false, done: stored.size, total, voice, auto: opts.auto, error: undefined });
    return;
  }
  setJob(bookId, { running: true, held: null, done: stored.size, total, voice, auto: opts.auto, error: undefined });
  if (opts.auto) logDiag("autosave-start", undefined, { done: stored.size, total });

  // Start from where the listener is, then wrap around to the beginning.
  for (const passage of passagesFrom(book, startAt)) {
    if (!isCurrent()) return;
    const missing = () => passage.sentences.some((_, n) => !isStored(clipKey(bookId, voice, clipKeyOf(passage, n))));
    if (missing()) {
      if (!(await waitForTurn(bookId, isCurrent))) return;
      // (The player may have made it meanwhile.)
      if (missing()) {
        try {
          await makePassage({ bookId, voice, passage, store: true, priority: PRIORITY.background, owner: ownerOf(bookId) });
        } catch (e) {
          return fail(e);
        }
      }
    }
    // Counts sentences made here and ones the player made meanwhile.
    for (const s of passage.sentences) if (sentenceStored(bookId, book, s.index)) stored.add(s.index);
    if (isCurrent()) setJob(bookId, { done: stored.size });
  }
  if (!isCurrent()) return;
  runs.delete(bookId);
  setJob(bookId, { running: false, held: null, done: stored.size });
  if (opts.auto) logDiag("autosave-done", undefined, { total });
}

function stopRun(bookId: string) {
  runs.get(bookId)?.stop.abort();
  runs.delete(bookId);
  release(ownerOf(bookId));
  setJob(bookId, { running: false, held: null });
}

/** "Pause saving": stop now and don't start again by itself for this book. */
export function stopSavingOffline(bookId: string) {
  setPaused(bookId, true);
  forced.delete(bookId);
  stopRun(bookId);
}

/**
 * "Continue saving" (after a pause): saving follows the background-save setting again.
 * "Save whole book" / "Save now anyway" (`now`): save regardless of the charger.
 */
export function resumeSavingOffline(bookId: string, book: BookSpeech, startAt = 0, now = false) {
  setPaused(bookId, false);
  if (now) {
    forced.add(bookId);
    logDiag("autosave-forced", undefined, { setting: useSettingsStore.getState().backgroundSave, charging: usePowerStore.getState().charging });
  }
  // A run that's waiting for the charger picks the change up by itself.
  if (runs.has(bookId)) return Promise.resolve();
  return saveBookOffline(bookId, book, startAt, { auto: useKokoroStore.getState().status === "ready" });
}

/** Called while a book is open and the narrator is loaded. Does nothing if the person paused saving for this book. */
export function startAutoSave(bookId: string, book: BookSpeech, startAt = 0) {
  if (useOfflineStore.getState().paused[bookId]) return;
  if (useKokoroStore.getState().status !== "ready") return;
  // A run asked for by the person carries on, with the new sounds if a pronunciation changed.
  const run = runs.get(bookId);
  const redo = run && !run.auto && run.book !== book && run.book.voice === book.voice;
  if (redo) stopRun(bookId);
  void saveBookOffline(bookId, book, startAt, { auto: !redo });
}

/** The book was closed (or the voice changed): stop an automatic run, leave a manual one alone. */
export function stopAutoSave(bookId: string) {
  if (runs.get(bookId)?.auto) stopRun(bookId);
}
