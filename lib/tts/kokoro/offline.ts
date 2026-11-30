"use client";

import { create } from "zustand";
import { logDiag } from "@/lib/diagnostics";
import { clipKey, knownClips } from "./clip-cache";
import { readAheadSatisfied } from "./continuous";
import { cancelQueued, hasForegroundWork, PRIORITY, synthesize, useKokoroStore } from "./engine";

/**
 * Saving a book for offline listening: generate and store every sentence
 * with the chosen voice, in the background, without interrupting what's
 * playing.
 *
 * It happens by itself while a book is open and the narrator is loaded
 * ("auto"), starting from where the listener is. It only uses the voice when
 * the player has its read-ahead in hand, so it never delays the sentence
 * that's about to play. The person can pause it per book; that choice is
 * remembered.
 */

interface OfflineJob {
  done: number;
  total: number;
  running: boolean;
  voice: string;
  /** Started automatically (vs. "Save whole book"). */
  auto?: boolean;
  error?: string;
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

/** Current run per book; a run stops as soon as it's no longer the current one. */
const runs = new Map<string, number>();
/** Books whose current run was started automatically. */
const autoRuns = new Set<string>();
let runCounter = 0;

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

/** How much of a book is already stored for a voice (fast: reads keys only). */
export async function measureOffline(bookId: string, texts: string[], voice: string) {
  const known = await knownClips();
  const unique = [...new Set(texts)];
  const done = unique.filter((t) => known.has(clipKey(bookId, voice, t))).length;
  const current = useOfflineStore.getState().jobs[bookId];
  if (!current?.running) setJob(bookId, { done, total: unique.length, voice, running: false });
  return { done, total: unique.length };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until the voice isn't needed for listening. Returns false if this run was stopped meanwhile. */
async function waitForTurn(isCurrent: () => boolean): Promise<boolean> {
  while (isCurrent()) {
    const loaded = useKokoroStore.getState().status === "ready";
    if (!loaded || (readAheadSatisfied() && !hasForegroundWork())) return true;
    await sleep(500);
  }
  return false;
}

export async function saveBookOffline(bookId: string, texts: string[], voice: string, startAt = 0, opts: { auto?: boolean } = {}) {
  if (runs.has(bookId) || useOfflineStore.getState().jobs[bookId]?.running) return;
  const run = ++runCounter;
  runs.set(bookId, run);
  if (opts.auto) autoRuns.add(bookId);
  else autoRuns.delete(bookId);
  const isCurrent = () => runs.get(bookId) === run;
  if (!opts.auto) {
    try {
      await navigator.storage?.persist?.();
    } catch {
      /* best effort: asks the browser not to evict our storage */
    }
  }
  const known = await knownClips();
  // Start from where the listener is, then wrap around to the beginning.
  const ordered = [...texts.slice(startAt), ...texts.slice(0, startAt)];
  const unique = [...new Set(ordered)];
  const counted = new Set(unique.filter((t) => known.has(clipKey(bookId, voice, t))));
  if (!isCurrent()) return;
  if (counted.size >= unique.length) {
    runs.delete(bookId);
    setJob(bookId, { running: false, done: counted.size, total: unique.length, voice, auto: opts.auto, error: undefined });
    return;
  }
  setJob(bookId, { running: true, done: counted.size, total: unique.length, voice, auto: opts.auto, error: undefined });
  if (opts.auto) logDiag("autosave-start", undefined, { done: counted.size, total: unique.length });

  for (const text of unique) {
    if (!isCurrent()) return;
    if (counted.has(text)) continue;
    const key = clipKey(bookId, voice, text);
    if (!known.has(key)) {
      if (!(await waitForTurn(isCurrent))) return;
      if (!known.has(key)) {
        try {
          await synthesize(key, text, voice, PRIORITY.background);
        } catch (e) {
          if (!isCurrent() || (e as { name?: string })?.name === "AbortError") return;
          runs.delete(bookId);
          setJob(bookId, { running: false, error: e instanceof Error ? e.message : "Stopped" });
          return;
        }
      }
    }
    // Counts sentences made here and ones the player made meanwhile.
    counted.add(text);
    if (isCurrent()) setJob(bookId, { done: counted.size });
  }
  if (!isCurrent()) return;
  runs.delete(bookId);
  setJob(bookId, { running: false, done: counted.size });
  if (opts.auto) logDiag("autosave-done", undefined, { total: unique.length });
}

function stopRun(bookId: string) {
  runs.delete(bookId);
  cancelQueued((k) => k.startsWith(`${bookId}|`));
  setJob(bookId, { running: false });
}

/** "Pause saving": stop now and don't start again by itself for this book. */
export function stopSavingOffline(bookId: string) {
  setPaused(bookId, true);
  stopRun(bookId);
}

/** "Continue saving" / "Save whole book". */
export function resumeSavingOffline(bookId: string, texts: string[], voice: string, startAt = 0) {
  setPaused(bookId, false);
  return saveBookOffline(bookId, texts, voice, startAt, { auto: useKokoroStore.getState().status === "ready" });
}

/** Called while a book is open and the narrator is loaded. Does nothing if the person paused saving for this book. */
export function startAutoSave(bookId: string, texts: string[], voice: string, startAt = 0) {
  if (useOfflineStore.getState().paused[bookId]) return;
  if (useKokoroStore.getState().status !== "ready") return;
  void saveBookOffline(bookId, texts, voice, startAt, { auto: true });
}

/** The book was closed (or the voice changed): stop an automatic run, leave a manual one alone. */
export function stopAutoSave(bookId: string) {
  if (runs.has(bookId) && autoRuns.has(bookId)) stopRun(bookId);
}
