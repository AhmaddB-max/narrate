"use client";

import { createStore, del, delMany, get, keys, set, type UseStore } from "idb-keyval";
import { isClipTiming, type ClipTiming } from "../timing";

/**
 * Stored narration: one compressed clip per sentence, kept in IndexedDB.
 * Key: "<bookId>|<voice>|<hash of the sentence text>", so editing a sentence
 * naturally produces a new clip, and removing a book removes its audio.
 */
let store: UseStore | null | undefined;
let known: Set<string> | null = null;
let knownLoading: Promise<Set<string>> | null = null;
const memory = new Map<string, Blob>(); // fallback when IndexedDB is blocked
/** Word timings of each clip (Kokoro's phoneme durations), same keys, in their own database. */
let timingStore: UseStore | null | undefined;
const timingMemory = new Map<string, ClipTiming>();

function idb(): UseStore | null {
  if (store !== undefined) return store;
  try {
    store = typeof indexedDB !== "undefined" ? createStore("narrate-audio", "clips") : null;
  } catch {
    store = null;
  }
  return store;
}

function timingIdb(): UseStore | null {
  if (timingStore !== undefined) return timingStore;
  try {
    timingStore = typeof indexedDB !== "undefined" ? createStore("narrate-timings", "timings") : null;
  } catch {
    timingStore = null;
  }
  return timingStore;
}

/** The word timings stored with a clip, if it has any (clips made before timings existed don't). */
export async function getTiming(key: string): Promise<ClipTiming | null> {
  const m = timingMemory.get(key);
  if (m) return m;
  const s = timingIdb();
  if (!s) return null;
  try {
    const t = await get<unknown>(key, s);
    return isClipTiming(t) ? t : null;
  } catch {
    return null;
  }
}

export async function putTiming(key: string, timing: ClipTiming): Promise<void> {
  const s = timingIdb();
  if (!s) {
    timingMemory.set(key, timing);
    return;
  }
  try {
    await set(key, timing, s);
  } catch {
    timingMemory.set(key, timing);
  }
}

/** 53-bit hash of a string (two FNV-1a passes), good enough to key sentences. */
export function textHash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}

export function clipKey(bookId: string, voice: string, text: string): string {
  return `${bookId}|${voice}|${textHash(text)}`;
}

export function knownClips(): Promise<Set<string>> {
  if (known) return Promise.resolve(known);
  knownLoading ??= (async () => {
    const s = idb();
    const list = s ? await keys(s).catch(() => []) : [];
    known = new Set(list.map(String));
    for (const k of memory.keys()) known.add(k);
    return known;
  })();
  return knownLoading;
}

export async function getClip(key: string): Promise<Blob | undefined> {
  const m = memory.get(key);
  if (m) return m;
  const s = idb();
  if (!s) return undefined;
  try {
    return await get<Blob>(key, s);
  } catch {
    return undefined;
  }
}

export async function putClip(key: string, blob: Blob): Promise<void> {
  (await knownClips()).add(key);
  const s = idb();
  if (!s) {
    memory.set(key, blob);
    return;
  }
  try {
    await set(key, blob, s);
  } catch {
    memory.set(key, blob);
  }
}

/** Forget one stored clip (e.g. it turned out to be damaged), so it gets made again. */
export async function deleteClip(key: string): Promise<void> {
  (await knownClips()).delete(key);
  memory.delete(key);
  timingMemory.delete(key);
  const s = idb();
  if (s) await del(key, s).catch(() => {});
  const t = timingIdb();
  if (t) await del(key, t).catch(() => {});
}

export async function deleteBookClips(bookId: string): Promise<void> {
  const k = await knownClips();
  const prefix = `${bookId}|`;
  const doomed = [...k].filter((x) => x.startsWith(prefix));
  doomed.forEach((x) => {
    k.delete(x);
    memory.delete(x);
    timingMemory.delete(x);
  });
  const s = idb();
  if (s && doomed.length) await delMany(doomed, s).catch(() => Promise.all(doomed.map((x) => del(x, s).catch(() => {}))));
  const t = timingIdb();
  if (t && doomed.length) await delMany(doomed, t).catch(() => {});
}
