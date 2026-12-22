"use client";

import { useEffect } from "react";
import { EditView } from "@/components/edit/edit-view";
import { LibraryView } from "@/components/library/library-view";
import { ReaderView } from "@/components/reader/reader-view";
import { loadAppConfig } from "@/hooks/use-app-config";
import { refreshDictionaries } from "@/lib/platform/keep-dictionary";
import { isNativeApp } from "@/lib/platform/native";
import { useRoute } from "@/lib/router";
import { useSettingsStore } from "@/lib/store/settings-store";
import { accentOf } from "@/lib/text/speech";
import { DEFAULT_KOKORO_VOICE } from "@/lib/tts/kokoro/voices";
import { PROVIDERS } from "@/lib/tts/registry";
import { startCloudSync } from "@/lib/sync/cloud";
import { nativeNarration } from "@/lib/tts/native/driver";
import { startBookPackages } from "@/lib/tts/native/book-package";

/** The whole app: one page, views chosen by the URL hash. */
export function App() {
  const route = useRoute();

  useEffect(() => {
    if (isNativeApp()) {
      // iPhone app: fetch the narrator voice on first launch (one time), then just load it.
      const s = useSettingsStore.getState();
      nativeNarration.setRouting(s.narratorDevice === "cpu" ? "cpu" : "auto");
      if (s.provider === "kokoro") nativeNarration.prepareModel();
      // Books sent from the Mac (AirDrop, Files, Import book), and the Mac-only actions.
      startBookPackages();
    }
    void startCloudSync();
    // Make sure the selected voice engine exists where this copy is running
    // (e.g. the on-device narrator can't load inside the Claude-hosted page).
    void loadAppConfig().then((config) => {
      const s = useSettingsStore.getState();
      const ok = PROVIDERS.find((p) => p.id === s.provider)?.where.includes(config.env);
      if (!ok) s.set({ provider: config.env === "claude" ? "web-speech" : "kokoro" });
    });
  }, []);

  // A British voice needs its own dictionary; keep it on the device as soon as one is chosen.
  const accent = useSettingsStore((s) => accentOf(s.voices.kokoro ?? DEFAULT_KOKORO_VOICE));
  useEffect(() => {
    void refreshDictionaries(accent);
  }, [accent]);

  const viewKey = route.name === "library" ? "library" : `${route.name}-${route.id}`;
  useEffect(() => {
    window.scrollTo({ top: 0 });
    if (viewKey === "library") document.title = "Narrate";
  }, [viewKey]);

  if (route.name === "book") return <ReaderView key={route.id} id={route.id} />;
  if (route.name === "edit") return <EditView key={route.id} id={route.id} />;
  return <LibraryView />;
}
