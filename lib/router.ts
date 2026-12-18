"use client";

import { useSyncExternalStore } from "react";

/**
 * Hash-based routing. Narrate runs both as a Next.js app and as a hosted
 * Claude page, where only a plain `#name` survives in the URL. So every view
 * is addressed by a hash of letters, digits and hyphens:
 *
 *   (empty)          library
 *   #book-<id>       reader
 *   #edit-<id>       review & edit
 *
 * One-off intents ("start playing", "just imported") travel alongside in
 * memory rather than in the URL.
 */

export type Route = { name: "library" } | { name: "book"; id: string } | { name: "edit"; id: string };
/** `prepare`: iPhone app on a Mac, start "Prepare whole book now" once the book is open. */
export type Intent = { play?: boolean; isNew?: boolean; prepare?: boolean };

let pendingIntent: Intent = {};

export function hrefFor(route: Route): string {
  if (route.name === "library") return "#";
  return `#${route.name}-${route.id}`;
}

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, "");
  const m = /^(book|edit)-([A-Za-z0-9-]+)$/.exec(h);
  if (m) return { name: m[1] as "book" | "edit", id: m[2] };
  return { name: "library" };
}

export function navigate(route: Route, intent: Intent = {}) {
  pendingIntent = intent;
  const target = hrefFor(route);
  if (route.name === "library") {
    // Clear the hash without leaving a dangling "#".
    try {
      history.pushState(null, "", location.pathname + location.search);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    } catch {
      location.hash = "";
    }
  } else if (location.hash !== target) {
    location.hash = target;
  } else {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
}

/** Read (and clear) the intent passed with the last navigation. */
export function takeIntent(): Intent {
  const i = pendingIntent;
  pendingIntent = {};
  return i;
}

/** Mark a plain link click with an intent before the browser follows the hash. */
export function withIntent(intent: Intent) {
  return () => {
    pendingIntent = intent;
  };
}

function subscribe(cb: () => void) {
  window.addEventListener("hashchange", cb);
  window.addEventListener("popstate", cb);
  return () => {
    window.removeEventListener("hashchange", cb);
    window.removeEventListener("popstate", cb);
  };
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(
    subscribe,
    () => location.hash,
    () => "",
  );
  return parseHash(hash);
}
