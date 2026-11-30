"use client";

import { create } from "zustand";

export type PlayerStatus = "idle" | "loading" | "playing" | "paused" | "ended" | "error";

interface PlayerState {
  bookId: string | null;
  status: PlayerStatus;
  /** Current segment (sentence) index. */
  index: number;
  total: number;
  /** Character range of the word being spoken within the current segment. */
  word: [number, number] | null;
  error: string | null;
  /** Explanations read aloud use a separate "aside" channel. */
  aside: "idle" | "playing";
}

export const usePlayerStore = create<PlayerState>()(() => ({
  bookId: null,
  status: "idle",
  index: 0,
  total: 0,
  word: null,
  error: null,
  aside: "idle",
}));
