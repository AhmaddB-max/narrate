"use client";

import { useEffect, useMemo } from "react";
import { CircleCheckIcon, CloudDownloadIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { Tooltip } from "@/components/ui/tooltip";
import { usePowerStore, watchBattery } from "@/lib/platform/battery";
import { isNativeApp } from "@/lib/platform/native";
import { usePlayerStore } from "@/lib/store/player-store";
import { usePronunciationStore } from "@/lib/store/pronunciation-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import type { NarrationIndex } from "@/lib/text/narration";
import { formatDuration, WORDS_PER_MINUTE } from "@/lib/text/narration";
import { useKokoroStore } from "@/lib/tts/kokoro/engine";
import { measureOffline, resumeSavingOffline, startAutoSave, stopAutoSave, stopSavingOffline, useOfflineStore } from "@/lib/tts/kokoro/offline";
import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from "@/lib/tts/kokoro/voices";
import { narrator } from "@/lib/tts/controller";
import { nativeNarration } from "@/lib/tts/native/driver";

/**
 * Generates and stores the whole book's narration so it plays with no
 * connection. While the book is open and the narrator is loaded this happens
 * by itself in the background (pausable here), by default only while the
 * device is charging. In the iPhone app the native side does the saving; this
 * shows its progress and pauses or resumes it.
 */
export function OfflineButton({ bookId, index }: { bookId: string; index: NarrationIndex }) {
  const provider = useSettingsStore((s) => s.provider);
  const voice = useSettingsStore((s) => s.voices.kokoro) ?? DEFAULT_KOKORO_VOICE;
  const job = useOfflineStore((s) => s.jobs[bookId]);
  const paused = useOfflineStore((s) => Boolean(s.paused[bookId]));
  const speed = useKokoroStore((s) => s.speed);
  const modelReady = useKokoroStore((s) => s.status === "ready");
  // What the narrator reads (pronunciation fixes applied): the stored audio is keyed by it.
  const pronunciations = usePronunciationStore((s) => s.entries);
  const texts = useMemo(() => {
    void pronunciations; // recompute when your pronunciations change
    return index.segments.map((_, i) => narrator.spokenFor(index, i, "web").spoken);
  }, [index, pronunciations]);
  const native = isNativeApp();
  const batteryKnown = usePowerStore((s) => s.supported);

  useEffect(() => {
    if (!native) watchBattery();
  }, [native]);

  useEffect(() => {
    if (provider !== "kokoro") return;
    if (native) nativeNarration.refreshOffline(bookId);
    else void measureOffline(bookId, texts, voice);
  }, [provider, bookId, texts, voice, native, modelReady]);

  // Save the book by itself while it's open and the narrator is loaded (natively, the app does this itself).
  useEffect(() => {
    if (native || provider !== "kokoro" || !modelReady || paused) return;
    startAutoSave(bookId, texts, voice, usePlayerStore.getState().index);
    return () => stopAutoSave(bookId);
  }, [provider, modelReady, paused, bookId, texts, voice, native]);

  const pauseSaving = () => (native ? nativeNarration.stopSaving(bookId) : stopSavingOffline(bookId));
  /** `now`: save regardless of the charger ("Save whole book", "Save now anyway"). */
  const resumeSaving = (now: boolean) =>
    native ? nativeNarration.saveOffline(bookId, now) : void resumeSavingOffline(bookId, texts, voice, usePlayerStore.getState().index, now);

  if (provider !== "kokoro") return null;

  const done = job?.voice === voice ? job.done : 0;
  const total = job?.voice === voice ? job.total : texts.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const complete = total > 0 && done >= total;
  const running = job?.running && job.voice === voice;
  const held = !complete && !paused && job?.voice === voice ? (job?.held ?? null) : null;
  const device = native ? "iPhone" : "device";
  const heldText: Record<string, string> = {
    charger: `To save battery, the rest of this book is saved only while your ${device} is charging. As you listen, the next few minutes are always prepared.${
      !native && batteryKnown === false ? " This browser can't tell whether it's charging." : ""
    }`,
    setting: "Saving whole books in the background is off in Settings. As you listen, the next few minutes are always prepared.",
    strain: `Saving is resting because your ${device} is working hard. It carries on by itself.`,
    "low-power": "Saving waits while Low Power Mode is on. As you listen, the next few minutes are still prepared.",
    thermal: "Saving waits until your iPhone cools down. As you listen, the next minute or so is still prepared.",
  };
  const voiceName = KOKORO_VOICES.find((v) => v.id === voice)?.name ?? voice;
  // Rough time left: remaining audio divided by how much faster than real time this device generates.
  const remainingMinutes = speed ? ((1 - done / Math.max(1, total)) * index.totalWords) / WORDS_PER_MINUTE / speed : null;

  return (
    <Popover>
      <Tooltip
        label={
          complete
            ? "Narration saved for offline"
            : running
              ? `Saving for offline: ${pct}%`
              : held === "charger"
                ? `Saved ${pct}%; the rest waits for the charger`
                : "Save narration for offline"
        }
      >
        <PopoverTrigger asChild>
          <Button variant="quiet" size={running ? "sm" : "icon"} aria-label="Offline narration" className={running ? "tabular-nums max-sm:size-9 max-sm:px-0" : undefined}>
            {complete ? <CircleCheckIcon className="text-primary" /> : <CloudDownloadIcon />}
            {running && <span className="hidden text-xs sm:inline">{pct}%</span>}
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-80">
        <p className="text-sm font-medium">
          {complete ? "Ready to listen offline" : running ? "Saving this book" : held ? "Saving is waiting" : "Listen without a connection"}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {held
            ? heldText[held]
            : complete
            ? `Every sentence is stored on this device in ${voiceName}'s voice. It plays in airplane mode at any speed.`
            : running && job?.auto
              ? native
                ? `While this book is open, Narrate saves every sentence in ${voiceName}'s voice on this iPhone, a little ahead of where you're listening, so it plays with no connection.`
                : `While this book is open, Narrate saves every sentence in ${voiceName}'s voice on this device, a little ahead of where you're listening, so it plays with no connection.`
              : paused
                ? "Saving is paused for this book. Narration still plays; it just won't be stored ahead of time."
                : native
                  ? `Narrate generates every sentence in ${voiceName}'s voice and stores it on this iPhone while the book is open.`
                  : `Narrate generates every sentence in ${voiceName}'s voice and stores it on this device. Keep this page open while it saves.`}
        </p>
        <div className="mt-4 flex items-center gap-3">
          <Progress value={pct} aria-label="Saved for offline" />
          <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">{pct}%</span>
        </div>
        {running && remainingMinutes !== null && (
          <p className="mt-2 text-xs text-muted-foreground">About {formatDuration(remainingMinutes)} to go on this device.</p>
        )}
        {job?.error && <p className="mt-2 text-xs text-destructive">{job.error}</p>}
        {!complete && (
          <div className="mt-4">
            {running ? (
              <Button variant="outline" size="sm" onClick={pauseSaving}>
                <SquareIcon className="size-3 fill-current" />
                Pause saving
              </Button>
            ) : held === "charger" || held === "setting" ? (
              <Button size="sm" variant="outline" onClick={() => resumeSaving(true)}>
                <CloudDownloadIcon />
                Save now anyway
              </Button>
            ) : held ? null : (
              <Button size="sm" onClick={() => resumeSaving(!paused)}>
                <CloudDownloadIcon />
                {paused ? "Continue saving" : done > 0 ? "Continue saving" : "Save whole book"}
              </Button>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
