"use client";

import { createStore, del, get, set, type UseStore } from "idb-keyval";
import type { Book } from "@/types/book";

/**
 * Full book contents live in IndexedDB (books can be several MB of text,
 * well past localStorage limits). Small metadata lives in Zustand/localStorage.
 *
 * Some embedded contexts block IndexedDB. Then books are kept in memory for
 * the visit (and, on the Claude-hosted version, in the synced cloud copy).
 */
let store: UseStore | null | undefined;
const memory = new Map<string, Book>();

function idb(): UseStore | null {
  if (store !== undefined) return store;
  try {
    store = typeof indexedDB !== "undefined" ? createStore("narrate", "books") : null;
  } catch {
    store = null;
  }
  return store;
}

export async function saveBook(book: Book): Promise<void> {
  memory.set(book.id, book);
  const s = idb();
  if (!s) return;
  try {
    await set(book.id, book, s);
  } catch (err) {
    if ((err as { name?: string })?.name === "QuotaExceededError") {
      throw new Error("Your browser is out of storage space. Remove a book from the library and try again.");
    }
    store = null; // IndexedDB unusable here; keep going in memory.
  }
}

export async function loadBook(id: string): Promise<Book | undefined> {
  const s = idb();
  if (s) {
    try {
      const b = await get<Book>(id, s);
      if (b) return b;
    } catch {
      store = null;
    }
  }
  return memory.get(id);
}

export async function deleteBook(id: string): Promise<void> {
  memory.delete(id);
  const s = idb();
  if (!s) return;
  try {
    await del(id, s);
  } catch {
    /* nothing to delete */
  }
}
