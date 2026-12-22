"use client";

import { createStore, del, delMany, get, keys, setMany, type UseStore } from "idb-keyval";
import { isClipTiming, type ClipTiming } from "../timing";

/**
 * Stored narration: one compressed clip per sentence, kept in IndexedDB.
 * Key: "<bookId>|<voice>|<passage>.<n>" (see `clipKeyOf` in ../passages.ts). The passage part
 * covers everything that decides how the clip sounds, so editing a sentence or
 * fixing a pronunciation makes new clips for just the passages it changes, and
 * removing a book removes its audio.
 *
 * Before passages, clips were keyed by a hash of one sentence's text ("<bookId>|<voice>|<hash>",
 * no dot). Nothing can find those any more; `forgetOldClips` clears them out.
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

/** Full key of a clip: `clip` is what `clipKeyOf` in ../passages.ts gives. */
export function clipKey(bookId: string, voice: string, clip: string): string {
  return `${bookId}|${voice}|${clip}`;
}

/** Is this clip stored? Only certain once `knownClips()` has resolved (see `clipsListed`). */
export const isStored = (key: string): boolean => known?.has(key) ?? false;
/** True once the list of stored clips has been read. */
export const clipsListed = (): boolean => known !== null;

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

/** Store a passage's clips. They can be read at once (from memory until they're written, or for good if that fails). */
export async function putClips(clips: ReadonlyArray<{ key: string; blob: Blob; timing: ClipTiming }>): Promise<void> {
  for (const c of clips) {
    memory.set(c.key, c.blob);
    timingMemory.set(c.key, c.timing);
    known?.add(c.key);
  }
  const s = idb();
  const t = timingIdb();
  if (!s || !t) return;
  try {
    // Timings first: a stored clip always has them.
    await setMany(clips.map((c) => [c.key, c.timing]), t);
    await setMany(clips.map((c) => [c.key, c.blob]), s);
  } catch {
    return; // storage is full or blocked: they stay in memory for this visit
  }
  for (const c of clips) {
    if (memory.get(c.key) === c.blob) memory.delete(c.key);
    if (timingMemory.get(c.key) === c.timing) timingMemory.delete(c.key);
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

async function deleteClips(doomed: string[]): Promise<void> {
  if (!doomed.length) return;
  const k = await knownClips();
  for (const x of doomed) {
    k.delete(x);
    memory.delete(x);
    timingMemory.delete(x);
  }
  const s = idb();
  if (s) await delMany(doomed, s).catch(() => Promise.all(doomed.map((x) => del(x, s).catch(() => {}))));
  const t = timingIdb();
  if (t) await delMany(doomed, t).catch(() => {});
}

export async function deleteBookClips(bookId: string): Promise<void> {
  const prefix = `${bookId}|`;
  await deleteClips([...(await knownClips())].filter((x) => x.startsWith(prefix)));
}

/** Remove a book's audio from before passages (any voice): nothing can play it any more. Returns how many sentences that was. */
export async function forgetOldClips(bookId: string): Promise<number> {
  const prefix = `${bookId}|`;
  const old = [...(await knownClips())].filter((x) => x.startsWith(prefix) && !/\.\d+$/.test(x));
  await deleteClips(old);
  return old.length;
}

/** Remove a voice's clips of a book that aren't in its current plan (the text or a pronunciation changed since). */
export async function keepOnly(bookId: string, voice: string, wanted: ReadonlySet<string>): Promise<number> {
  const prefix = clipKey(bookId, voice, "");
  const stale = [...(await knownClips())].filter((x) => x.startsWith(prefix) && !wanted.has(x));
  await deleteClips(stale);
  return stale.length;
}
