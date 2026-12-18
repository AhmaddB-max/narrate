"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { ExplanationStyleId } from "@/lib/explain/styles";
import type { BackgroundSave } from "@/lib/tts/power-policy";
import type { ProviderId } from "@/lib/tts/types";

export type ReaderFont = "serif" | "sans";
export type ReaderWidth = "narrow" | "normal" | "wide";
/** Where the on-device narrator runs: chosen for this device, the graphics chip (WebGPU) or the processor (WebAssembly). */
export type NarratorDevice = "auto" | "gpu" | "cpu";

export interface SettingsState {
  // Narration
  provider: ProviderId;
  /** Selected voice per provider. */
  voices: Partial<Record<ProviderId, string>>;
  rate: number;
  volume: number;
  muted: boolean;
  narratorDevice: NarratorDevice;
  /** Save the whole book ahead of time: only while charging (default), always, or never. */
  backgroundSave: BackgroundSave;
  // Reading
  font: ReaderFont;
  fontSize: number;
  lineHeight: number;
  width: ReaderWidth;
  wordHighlight: boolean;
  followNarration: boolean;
  // Explanations
  defaultStyle: ExplanationStyleId;
  readExplanationsAloud: boolean;

  set: (patch: Partial<Omit<SettingsState, "set" | "setVoice">>) => void;
  setVoice: (provider: ProviderId, voiceId: string) => void;
}

export const RATE_MIN = 0.75;
export const RATE_MAX = 2;
export const RATE_PRESETS = [0.75, 1, 1.25, 1.5, 1.75, 2];

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      provider: "kokoro",
      voices: {},
      rate: 1,
      volume: 1,
      muted: false,
      narratorDevice: "auto",
      backgroundSave: "charging",
      font: "serif",
      fontSize: 20,
      lineHeight: 1.7,
      width: "normal",
      wordHighlight: true,
      followNarration: true,
      defaultStyle: "feynman",
      readExplanationsAloud: false,
      set: (patch) => set(patch),
      setVoice: (provider, voiceId) => set((s) => ({ voices: { ...s.voices, [provider]: voiceId } })),
    }),
    {
      name: "narrate-settings",
      storage: createJSONStorage(() => localStorage),
      version: 1,
      partialize: (state) => {
        const { set, setVoice, ...rest } = state;
        void set;
        void setVoice;
        return rest;
      },
    },
  ),
);
