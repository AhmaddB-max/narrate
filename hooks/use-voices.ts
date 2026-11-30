"use client";

import { useEffect, useState } from "react";
import { getProvider } from "@/lib/tts/registry";
import type { ProviderId, Voice } from "@/lib/tts/types";
import { useSettingsStore } from "@/lib/store/settings-store";

/** Loads the voices for a provider and makes sure a sensible default is selected. */
export function useVoices(provider: ProviderId) {
  const [result, setResult] = useState<{ provider: ProviderId | null; voices: Voice[]; error: string | null }>({
    provider: null,
    voices: [],
    error: null,
  });
  const loading = result.provider !== provider;
  const voices = loading ? [] : result.voices;
  const error = loading ? null : result.error;
  const selected = useSettingsStore((s) => s.voices[provider]);
  const setVoice = useSettingsStore((s) => s.setVoice);

  useEffect(() => {
    let alive = true;
    getProvider(provider)
      .getVoices()
      .then((v) => {
        if (!alive) return;
        setResult({ provider, voices: v, error: null });
        const current = useSettingsStore.getState().voices[provider];
        if (v.length && (!current || !v.some((x) => x.id === current))) setVoice(provider, v[0].id);
      })
      .catch((e: unknown) => alive && setResult({ provider, voices: [], error: e instanceof Error ? e.message : "Couldn't load voices." }));
    return () => {
      alive = false;
    };
  }, [provider, setVoice]);

  return { voices, loading, error, selected };
}
