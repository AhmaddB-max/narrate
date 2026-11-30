"use client";

/* eslint-disable @typescript-eslint/no-explicit-any */
import { create } from "zustand";
import { capability, type ClaudeAssets, type ClaudeUser } from "@/lib/platform/claude";
import { deleteBook as deleteLocalBook, loadBook as loadLocalBook, saveBook as saveLocalBook } from "@/lib/storage/db";
import { metaFromBook, useLibraryStore } from "@/lib/store/library-store";
import { useProgressStore } from "@/lib/store/progress-store";
import type { Book, BookMeta, Bookmark, BookProgress } from "@/types/book";

/**
 * Cross-device sync for the hosted version.
 *
 * Each person's data lives in their private `data/users/<id>/` area:
 *   book-<bookId>   { kind: "book", meta, assetId, updatedAt }   (text stored as a JSON asset)
 *   state-<bookId>  { kind: "state", progress, bookmarks, updatedAt }
 *
 * Strategy: pull everything when the page opens or comes back to the
 * foreground; push a book after import or edits, and reading state a few
 * seconds after it changes. Conflicts resolve last-writer-wins by updatedAt.
 */

export type SyncStatus = "off" | "connecting" | "syncing" | "synced" | "error";
export const useSyncStore = create<{ status: SyncStatus; message?: string }>(() => ({ status: "off" }));

interface Cloud {
  db: any;
  assets: ClaudeAssets | null;
  uid: string;
}

let cloudPromise: Promise<Cloud | null> | null = null;
const MAX_BOOK_BYTES = 19 * 1024 * 1024;

export function getCloud(): Promise<Cloud | null> {
  cloudPromise ??= (async () => {
    const [db, user, assets] = await Promise.all([
      capability("db"),
      capability<ClaudeUser>("user"),
      capability<ClaudeAssets>("assets"),
    ]);
    if (!db || !user) return null;
    const uid = await user.id().catch(() => null);
    if (!uid) return null;
    return { db, assets, uid };
  })();
  return cloudPromise;
}

const col = (c: Cloud) => c.db.collection(`data/users/${c.uid}`);

async function retry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (e?.code === "unavailable") {
      await new Promise((r) => setTimeout(r, 400 + Math.random() * 600));
      return fn();
    }
    throw e;
  }
}

// ── Books ────────────────────────────────────────────────────────────────

const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pushing = new Map<string, Promise<void>>();

/** Upload a book's text and metadata (after import, or debounced after edits). */
export async function pushBook(book: Book): Promise<void> {
  const cloud = await getCloud();
  if (!cloud?.assets) return;
  const prev = pushing.get(book.id) ?? Promise.resolve();
  const next = prev.then(async () => {
    const json = JSON.stringify(book);
    if (json.length > MAX_BOOK_BYTES) {
      useSyncStore.setState({ status: "error", message: `“${book.title}” is too large to sync, so it stays on this device.` });
      return;
    }
    const ref = col(cloud).doc(`book-${book.id}`);
    const existing = await retry<any>(() => ref.get()).catch(() => null);
    const oldAsset = existing?.exists ? (existing.data()?.assetId as string | undefined) : undefined;
    const uploaded = await cloud.assets!.upload(new Blob([json], { type: "application/json" }));
    await retry(() =>
      ref.set({ kind: "book", meta: { ...metaFromBook(book), cloud: true }, assetId: uploaded.id, updatedAt: book.updatedAt }),
    );
    // The previous copy of this book's text is superseded by the one just saved.
    if (oldAsset && oldAsset !== uploaded.id) await cloud.assets!.delete(oldAsset).catch(() => {});
    useLibraryStore.getState().markCloud(book.id);
  });
  pushing.set(
    book.id,
    next.catch(() => {}),
  );
  return next.catch((e) => {
    console.warn("[narrate] couldn't sync book", e);
  });
}

export function schedulePushBook(book: Book, delay = 4000) {
  clearTimeout(pushTimers.get(book.id));
  pushTimers.set(
    book.id,
    setTimeout(() => void pushBook(book), delay),
  );
}

/** Remove a book from every device (on a deliberate "Remove" by the person). */
export async function deleteRemoteBook(bookId: string): Promise<void> {
  const cloud = await getCloud();
  if (!cloud) return;
  try {
    const ref = col(cloud).doc(`book-${bookId}`);
    const snap = await ref.get();
    const assetId = snap.exists ? (snap.data()?.assetId as string | undefined) : undefined;
    await ref.delete();
    await col(cloud).doc(`state-${bookId}`).delete();
    if (assetId) await cloud.assets?.delete(assetId).catch(() => {});
  } catch (e) {
    console.warn("[narrate] couldn't delete synced copy", e);
  }
}

/** Fetch a book's text from the cloud copy (when it was added on another device). */
export async function fetchRemoteBook(bookId: string): Promise<Book | null> {
  const cloud = await getCloud();
  if (!cloud) return null;
  try {
    const snap = await retry<any>(() => col(cloud).doc(`book-${bookId}`).get());
    if (!snap.exists) return null;
    const assetId = snap.data()?.assetId as string | undefined;
    if (!assetId) return null;
    const res = await fetch(`/_blob/${encodeURIComponent(assetId)}`);
    if (!res.ok) return null;
    const book = (await res.json()) as Book;
    await saveLocalBook(book).catch(() => {});
    return book;
  } catch (e) {
    console.warn("[narrate] couldn't download book", e);
    return null;
  }
}

/** Local copy if it's current, otherwise the synced copy. */
export async function loadBookAnywhere(id: string): Promise<Book | undefined> {
  const local = await loadLocalBook(id).catch(() => undefined);
  const meta = useLibraryStore.getState().books.find((b) => b.id === id);
  if (local && (!meta || local.updatedAt >= meta.updatedAt)) return local;
  const remote = await fetchRemoteBook(id);
  return remote ?? local;
}

// ── Reading state (progress + bookmarks) ─────────────────────────────────

const stateTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lastPushedState = new Map<string, string>();

async function pushState(bookId: string) {
  const cloud = await getCloud();
  if (!cloud) return;
  const s = useProgressStore.getState();
  const body = {
    kind: "state",
    bookId,
    progress: s.progress[bookId] ?? null,
    bookmarks: s.bookmarks[bookId] ?? [],
    updatedAt: s.stateUpdatedAt[bookId] ?? Date.now(),
  };
  const key = JSON.stringify(body);
  if (lastPushedState.get(bookId) === key) return;
  lastPushedState.set(bookId, key);
  await retry(() => col(cloud).doc(`state-${bookId}`).set(body)).catch((e: unknown) => console.warn("[narrate] state sync failed", e));
}

function flushStates() {
  for (const [bookId, t] of stateTimers) {
    clearTimeout(t);
    void pushState(bookId);
  }
  stateTimers.clear();
}

// ── Full pull / merge ────────────────────────────────────────────────────

let pulling: Promise<void> | null = null;

async function pullAll() {
  const cloud = await getCloud();
  if (!cloud) return;
  useSyncStore.setState({ status: "syncing" });
  try {
    const snap = await retry<any>(() => col(cloud).get());
    const remoteBooks = new Map<string, { meta: BookMeta; updatedAt: number }>();
    const remoteStates = new Map<string, { progress: BookProgress | null; bookmarks: Bookmark[]; updatedAt: number }>();
    for (const d of snap.docs) {
      const data = d.data() as any;
      if (data?.kind === "book" && data.meta?.id) remoteBooks.set(data.meta.id, { meta: data.meta, updatedAt: data.updatedAt ?? 0 });
      if (data?.kind === "state" && data.bookId) remoteStates.set(data.bookId, data);
    }

    const lib = useLibraryStore.getState();
    // Books added or edited on another device
    for (const [id, r] of remoteBooks) {
      const local = lib.books.find((b) => b.id === id);
      if (!local || r.updatedAt > local.updatedAt) lib.upsertMeta({ ...r.meta, cloud: true });
    }
    // Books removed on another device, and local books not yet uploaded
    for (const meta of useLibraryStore.getState().books) {
      if (remoteBooks.has(meta.id)) continue;
      if (meta.cloud) {
        useLibraryStore.getState().remove(meta.id);
        useProgressStore.getState().forgetBook(meta.id);
        await deleteLocalBook(meta.id).catch(() => {});
      } else {
        const book = await loadLocalBook(meta.id).catch(() => undefined);
        if (book) await pushBook(book);
      }
    }

    // Reading state: newest wins, per book
    const ps = useProgressStore.getState();
    for (const [bookId, r] of remoteStates) {
      const localAt = ps.stateUpdatedAt[bookId] ?? 0;
      if (r.updatedAt > localAt) {
        ps.applyRemoteState(bookId, r.progress ?? undefined, r.bookmarks ?? [], r.updatedAt);
        lastPushedState.set(bookId, JSON.stringify({ kind: "state", bookId, progress: r.progress ?? null, bookmarks: r.bookmarks ?? [], updatedAt: r.updatedAt }));
      } else if (localAt > r.updatedAt) {
        void pushState(bookId);
      }
    }
    for (const bookId of Object.keys(ps.stateUpdatedAt)) {
      if (!remoteStates.has(bookId) && remoteBooks.has(bookId)) void pushState(bookId);
    }
    useSyncStore.setState({ status: "synced", message: undefined });
  } catch (e: any) {
    console.warn("[narrate] sync failed", e);
    useSyncStore.setState({ status: "error", message: e?.code === "quota_exceeded" ? "Your synced storage is full. Remove a book to free space." : undefined });
  }
}

export function syncNow(): Promise<void> {
  pulling ??= pullAll().finally(() => (pulling = null));
  return pulling;
}

let started = false;

/** Called once at startup. A no-op outside the Claude-hosted page. */
export async function startCloudSync() {
  if (started) return;
  started = true;
  useSyncStore.setState({ status: "connecting" });
  const cloud = await getCloud();
  if (!cloud) {
    useSyncStore.setState({ status: "off" });
    return;
  }
  await syncNow();

  // Push reading state a few seconds after it changes.
  useProgressStore.subscribe((s, prev) => {
    for (const bookId of Object.keys(s.stateUpdatedAt)) {
      if (s.stateUpdatedAt[bookId] === prev.stateUpdatedAt[bookId]) continue;
      clearTimeout(stateTimers.get(bookId));
      stateTimers.set(
        bookId,
        setTimeout(() => {
          stateTimers.delete(bookId);
          void pushState(bookId);
        }, 6000),
      );
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushStates();
    else void syncNow();
  });
  window.addEventListener("pagehide", flushStates);
}
