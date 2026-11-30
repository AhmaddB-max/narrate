"use client";

import { create } from "zustand";
import { clipKey, knownClips } from "./clip-cache";
import { cancelQueued, PRIORITY, synthesize } from "./engine";

/**
 * "Save for offline": generate and store every sentence of a book with the
 * chosen voice, in the background, without interrupting what's playing.
 */

interface OfflineJob {
  done: number;
  total: number;
  running: boolean;
  voice: string;
  error?: string;
}

export const useOfflineStore = create<{ jobs: Record<string, OfflineJob> }>(() => ({ jobs: {} }));
const cancelled = new Set<string>();

function setJob(bookId: string, patch: Partial<OfflineJob>) {
  useOfflineStore.setState((s) => ({
    jobs: { ...s.jobs, [bookId]: { ...(s.jobs[bookId] ?? { done: 0, total: 0, running: false, voice: "" }), ...patch } },
  }));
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

export async function saveBookOffline(bookId: string, texts: string[], voice: string, startAt = 0) {
  if (useOfflineStore.getState().jobs[bookId]?.running) return;
  cancelled.delete(bookId);
  try {
    await navigator.storage?.persist?.();
  } catch {
    /* best effort: asks the browser not to evict our storage */
  }
  const known = await knownClips();
  // Start from where the listener is, then wrap around to the beginning.
  const ordered = [...texts.slice(startAt), ...texts.slice(0, startAt)];
  const unique = [...new Set(ordered)];
  let done = unique.filter((t) => known.has(clipKey(bookId, voice, t))).length;
  setJob(bookId, { running: true, done, total: unique.length, voice, error: undefined });

  for (const text of unique) {
    if (cancelled.has(bookId)) break;
    const key = clipKey(bookId, voice, text);
    if (known.has(key)) continue;
    try {
      await synthesize(key, text, voice, PRIORITY.background);
      done++;
      setJob(bookId, { done });
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") break;
      setJob(bookId, { running: false, error: e instanceof Error ? e.message : "Stopped" });
      return;
    }
  }
  setJob(bookId, { running: false });
}

export function stopSavingOffline(bookId: string) {
  cancelled.add(bookId);
  cancelQueued((k) => k.startsWith(`${bookId}|`));
  setJob(bookId, { running: false });
}
