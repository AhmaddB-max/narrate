"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { Book, BookMeta } from "@/types/book";
import { bookWordCount } from "@/lib/text/narration";

interface LibraryState {
  books: BookMeta[];
  upsertFromBook: (book: Book) => void;
  upsertMeta: (meta: BookMeta) => void;
  markCloud: (id: string) => void;
  remove: (id: string) => void;
}

export function metaFromBook(book: Book): BookMeta {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    fileName: book.fileName,
    pageCount: book.pageCount,
    wordCount: bookWordCount(book),
    chapterCount: book.chapters.filter((c) => c.included).length,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
    source: book.source,
  };
}

export const useLibraryStore = create<LibraryState>()(
  persist(
    (set) => ({
      books: [],
      upsertFromBook: (book) =>
        set((s) => {
          const prev = s.books.find((b) => b.id === book.id);
          const meta = { ...metaFromBook(book), cloud: prev?.cloud };
          return { books: prev ? s.books.map((b) => (b.id === book.id ? meta : b)) : [meta, ...s.books] };
        }),
      upsertMeta: (meta) =>
        set((s) => {
          const exists = s.books.some((b) => b.id === meta.id);
          const books = exists ? s.books.map((b) => (b.id === meta.id ? meta : b)) : [...s.books, meta];
          return { books: books.sort((a, b) => b.createdAt - a.createdAt) };
        }),
      markCloud: (id) => set((s) => ({ books: s.books.map((b) => (b.id === id ? { ...b, cloud: true } : b)) })),
      remove: (id) => set((s) => ({ books: s.books.filter((b) => b.id !== id) })),
    }),
    { name: "narrate-library", storage: createJSONStorage(() => localStorage), version: 1 },
  ),
);
