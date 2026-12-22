"use client";

import type { Accent } from "@/lib/text/speech";
import { logDiag } from "@/lib/diagnostics";
import { isNativeApp } from "./native";

/**
 * The offline app stores everything it needs when it's installed, except the
 * British dictionary: that is fetched and kept once a British voice is chosen,
 * and from then on (a new version of it too, after an update), because the
 * narrator needs it every time a book is opened, also for saved audio.
 *
 * The page puts the file in the cache itself rather than leaving it to the
 * service worker: on a first visit the worker isn't in charge of the page yet.
 * The worker then answers from that cache (vite.config.mts, `runtimeCaching`).
 */
const CACHE = "narrate-dictionaries";
/** Written by the offline build: { "gb": "assets/lexicon-gb-<hash>.js" }. */
const LIST = "dictionaries.json";

let keeping: Promise<boolean> | null = null;

/** Keep the dictionary `accent` needs for offline use. True when it's there (or comes with the app). */
export function keepDictionary(accent: Accent): Promise<boolean> {
  if (accent !== "gb" || !offlineApp()) return Promise.resolve(true);
  keeping ??= keep().then(
    (ok) => {
      if (!ok) keeping = null;
      return ok;
    },
    (err: unknown) => {
      keeping = null; // offline, most likely: tried again next time
      logDiag("error", `The British dictionary couldn't be kept for offline use: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    },
  );
  return keeping;
}

/** At app start: once a British voice has been used, keep the dictionary up to date whatever voice is chosen now. */
export async function refreshDictionaries(accent: Accent): Promise<void> {
  if (!offlineApp()) return;
  const kept = accent === "gb" || (await caches.has(CACHE).catch(() => false));
  if (kept) await keepDictionary("gb");
}

const offlineApp = () => typeof caches !== "undefined" && typeof navigator !== "undefined" && "serviceWorker" in navigator && !isNativeApp();

async function keep(): Promise<boolean> {
  const res = await fetch(new URL(LIST, document.baseURI));
  // Not the offline app (Next.js server, hosted page): nothing to keep.
  if (!res.ok || !/json/.test(res.headers.get("content-type") ?? "")) return true;
  const { gb } = (await res.json()) as { gb?: string };
  if (!gb) return true;
  const url = new URL(gb, document.baseURI).href;
  const cache = await caches.open(CACHE);
  if (!(await cache.match(url, { ignoreVary: true }))) await cache.add(url);
  // Only now is the previous version's no longer needed.
  for (const old of await cache.keys()) if (old.url !== url) await cache.delete(old);
  return true;
}
