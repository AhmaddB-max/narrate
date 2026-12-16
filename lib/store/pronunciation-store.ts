"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { wordKey, type Pronunciation } from "@/lib/text/pronounce";

/**
 * Your own pronunciations ("country" → "kun-tree"). Kept on this device and
 * used for every book. Changing them makes the narrator re-read the sentences
 * that contain the word (their stored audio is keyed by the spoken text).
 */
interface PronunciationState {
  entries: Pronunciation[];
  /** Add or replace the entry for a word. */
  save: (word: string, say: string) => void;
  remove: (word: string) => void;
}

export const usePronunciationStore = create<PronunciationState>()(
  persist(
    (set) => ({
      entries: [],
      save: (word, say) =>
        set((s) => {
          const key = wordKey(word);
          const clean = say.trim().replace(/\s+/g, " ");
          if (!key || !clean) return s;
          return { entries: [...s.entries.filter((e) => wordKey(e.word) !== key), { word: key, say: clean }].sort((a, b) => a.word.localeCompare(b.word)) };
        }),
      remove: (word) => set((s) => ({ entries: s.entries.filter((e) => wordKey(e.word) !== wordKey(word)) })),
    }),
    {
      name: "narrate-pronunciations",
      storage: createJSONStorage(() => localStorage),
      version: 1,
      partialize: (s) => ({ entries: s.entries }),
    },
  ),
);
