"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { Bookmark, BookProgress } from "@/types/book";

interface ProgressState {
  progress: Record<string, BookProgress>;
  bookmarks: Record<string, Bookmark[]>;
  lastOpened?: string;
  /** When each book's reading state last changed (drives cross-device sync). */
  stateUpdatedAt: Record<string, number>;
  applyRemoteState: (bookId: string, progress: BookProgress | undefined, bookmarks: Bookmark[], updatedAt: number) => void;
  setProgress: (bookId: string, progress: BookProgress) => void;
  setLastOpened: (bookId: string) => void;
  addBookmark: (bookId: string, bookmark: Bookmark) => void;
  removeBookmark: (bookId: string, bookmarkId: string) => void;
  forgetBook: (bookId: string) => void;
}

export const useProgressStore = create<ProgressState>()(
  persist(
    (set) => ({
      progress: {},
      bookmarks: {},
      stateUpdatedAt: {},
      setProgress: (bookId, progress) =>
        set((s) => ({ progress: { ...s.progress, [bookId]: progress }, stateUpdatedAt: { ...s.stateUpdatedAt, [bookId]: Date.now() } })),
      applyRemoteState: (bookId, progress, bookmarks, updatedAt) =>
        set((s) => {
          const nextProgress = { ...s.progress };
          if (progress) nextProgress[bookId] = progress;
          return {
            progress: nextProgress,
            bookmarks: { ...s.bookmarks, [bookId]: bookmarks },
            stateUpdatedAt: { ...s.stateUpdatedAt, [bookId]: updatedAt },
          };
        }),
      setLastOpened: (bookId) => set({ lastOpened: bookId }),
      addBookmark: (bookId, bookmark) =>
        set((s) => {
          const list = s.bookmarks[bookId] ?? [];
          if (list.some((b) => b.blockId === bookmark.blockId && b.sentence === bookmark.sentence)) return s;
          return {
            bookmarks: { ...s.bookmarks, [bookId]: [...list, bookmark].sort((a, b) => a.segment - b.segment) },
            stateUpdatedAt: { ...s.stateUpdatedAt, [bookId]: Date.now() },
          };
        }),
      removeBookmark: (bookId, bookmarkId) =>
        set((s) => ({
          bookmarks: { ...s.bookmarks, [bookId]: (s.bookmarks[bookId] ?? []).filter((b) => b.id !== bookmarkId) },
          stateUpdatedAt: { ...s.stateUpdatedAt, [bookId]: Date.now() },
        })),
      forgetBook: (bookId) =>
        set((s) => {
          const progress = { ...s.progress };
          const bookmarks = { ...s.bookmarks };
          const stateUpdatedAt = { ...s.stateUpdatedAt };
          delete progress[bookId];
          delete bookmarks[bookId];
          delete stateUpdatedAt[bookId];
          return { progress, bookmarks, stateUpdatedAt, lastOpened: s.lastOpened === bookId ? undefined : s.lastOpened };
        }),
    }),
    { name: "narrate-progress", storage: createJSONStorage(() => localStorage), version: 2, migrate: (state) => ({ stateUpdatedAt: {}, ...(state as object) }) as never },
  ),
);
