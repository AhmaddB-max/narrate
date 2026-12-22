"use client";

import { useEffect, useMemo, useRef } from "react";
import { CircleCheckIcon, CloudDownloadIcon, FolderDownIcon, PauseIcon, SendIcon, SquareIcon, ZapIcon } from "lucide-react";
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
import { formatBytes, sendToIPhone, useOnMac, usePackageStore } from "@/lib/tts/native/book-package";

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
  const native = isNativeApp();
  // The book as this voice speaks it (your pronunciations included): the stored audio is keyed by it.
  const pronunciations = usePronunciationStore((s) => s.entries);
  const speech = useMemo(() => {
    void pronunciations; // another one when your pronunciations change
    return native ? null : narrator.speechFor(index, voice);
  }, [index, pronunciations, voice, native]);
  const onMac = useOnMac();
  const batteryKnown = usePowerStore((s) => s.supported);

  useEffect(() => {
    if (!native) watchBattery();
  }, [native]);

  useEffect(() => {
    if (provider !== "kokoro") return;
    if (native) nativeNarration.refreshOffline(bookId);
  }, [provider, bookId, native, modelReady, voice]);

  useEffect(() => {
    if (provider !== "kokoro" || !speech) return;
    const stop = new AbortController();
    measureOffline(bookId, speech, usePlayerStore.getState().index, stop.signal).catch(() => {}); // playing reports what's wrong
    return () => stop.abort();
  }, [provider, bookId, speech]);

  // Save the book by itself while it's open and the narrator is loaded (natively, the app does this itself).
  useEffect(() => {
    if (!speech || provider !== "kokoro" || !modelReady || paused) return;
    startAutoSave(bookId, speech, usePlayerStore.getState().index);
    return () => stopAutoSave(bookId);
  }, [provider, modelReady, paused, bookId, speech]);

  const pauseSaving = () => (native ? nativeNarration.stopSaving(bookId) : stopSavingOffline(bookId));
  /** `now`: save regardless of the charger ("Save whole book", "Save now anyway"). */
  const resumeSaving = (now: boolean) => {
    if (speech) void resumeSavingOffline(bookId, speech, usePlayerStore.getState().index, now);
    else nativeNarration.saveOffline(bookId, now);
  };

  if (provider !== "kokoro") return null;

  const done = job?.voice === voice ? job.done : 0;
  const total = job?.voice === voice ? job.total : index.segments.length;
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
    thermal: "Your iPhone is very hot, so saving waits until it cools down and then carries on by itself. You can keep listening.",
  };
  const voiceName = KOKORO_VOICES.find((v) => v.id === voice)?.name ?? voice;
  // Rough time left: remaining audio divided by how much faster than real time this device generates.
  const remainingMinutes = job?.etaSeconds ? job.etaSeconds / 60 : speed && !native ? ((1 - done / Math.max(1, total)) * index.totalWords) / WORDS_PER_MINUTE / speed : null;
  /** Long books move slowly: one decimal at first, so it can be seen moving. */
  const pctText = pct < 10 && done > 0 && !complete ? `${((done / total) * 100).toFixed(1)}%` : `${pct}%`;
  const showPct = running || (!complete && done > 0);
  /** What counts for the listener isn't the whole book but how far they could go with no connection right now. */
  const readyMinutes = !complete && job?.voice === voice && job?.readySeconds !== undefined ? job.readySeconds / 60 : null;
  const ready = readyMinutes !== null && readyMinutes >= 1 ? formatDuration(readyMinutes) : null;

  if (native && onMac) {
    return (
      <Popover>
        <Tooltip label={complete ? "Ready to send to your iPhone" : running ? `Preparing: ${pct}%` : "Prepare for your iPhone"}>
          <PopoverTrigger asChild>
            <Button variant="quiet" size={running ? "sm" : "icon"} aria-label="Offline narration" className={running ? "tabular-nums max-sm:size-9 max-sm:px-0" : undefined}>
              {complete ? <CircleCheckIcon className="text-primary" /> : <CloudDownloadIcon />}
              {running && <span className="hidden text-xs sm:inline">{pct}%</span>}
            </Button>
          </PopoverTrigger>
        </Tooltip>
        <PopoverContent align="end" className="w-80">
          <MacPanel
            bookId={bookId}
            voiceName={voiceName}
            done={done}
            total={total}
            complete={complete}
            running={Boolean(running)}
            preparing={Boolean(job?.preparing) && !paused}
            held={held}
            etaSeconds={job?.preparing ? job.etaSeconds : undefined}
            speed={speed}
          />
        </PopoverContent>
      </Popover>
    );
  }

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
          <Button variant="quiet" size={showPct ? "sm" : "icon"} aria-label="Offline narration" className={showPct ? "gap-1 tabular-nums max-sm:h-9 max-sm:px-1.5" : undefined}>
            {complete ? <CircleCheckIcon className="text-primary" /> : <CloudDownloadIcon className={running ? "text-primary" : undefined} />}
            {showPct && <span className="text-xs whitespace-nowrap">{ready ?? pctText}</span>}
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-80">
        <p className="text-sm font-medium">
          {complete ? "Ready to listen offline" : ready ? `The next ${ready} are ready` : running ? "Saving this book" : held ? "Saving is waiting" : "Listen without a connection"}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {held
            ? heldText[held]
            : running && job?.slow
            ? "Your iPhone is warm, so saving goes slowly while it cools down. You can already listen."
            : ready
            ? "Start listening now: that much plays with no connection. The rest is added in the background, always ahead of you, so there's no need to wait for the whole book."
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
          <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">{pctText}</span>
        </div>
        {!complete && done > 0 && (
          <p className="mt-2 text-xs text-muted-foreground tabular-nums">
            {done.toLocaleString("en")} of {total.toLocaleString("en")} sentences saved
          </p>
        )}
        {native && running && (
          <p className="mt-2 text-xs text-muted-foreground">Keep Narrate open and charging. The screen stays on by itself until it&apos;s done.</p>
        )}
        {running && remainingMinutes !== null && (
          <p className="mt-2 text-xs text-muted-foreground">{native ? `The whole book, if you want all of it: about ${formatDuration(remainingMinutes)} more.` : `About ${formatDuration(remainingMinutes)} to go on this device.`}</p>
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

/**
 * The iPhone app running on a Mac: prepare the whole book at full speed, then
 * send it to the iPhone as one file (lib/tts/native/book-package.ts).
 */
function MacPanel({
  bookId,
  voiceName,
  done,
  total,
  complete,
  running,
  preparing,
  held,
  etaSeconds,
  speed,
}: {
  bookId: string;
  voiceName: string;
  done: number;
  total: number;
  complete: boolean;
  running: boolean;
  preparing: boolean;
  held: string | null;
  etaSeconds?: number;
  speed?: number | null;
}) {
  const exporting = usePackageStore((s) => (s.exporting?.bookId === bookId ? s.exporting : null));
  const last = usePackageStore((s) => (s.lastExport?.bookId === bookId ? s.lastExport : null));
  const sendRef = useRef<HTMLButtonElement>(null);
  const pct = total ? Math.round((done / total) * 100) : 0;
  const active = preparing && running;
  const exportPct = exporting?.total ? Math.round((exporting.done / exporting.total) * 100) : 0;

  return (
    <div>
      <p className="text-sm font-medium">{complete ? "Ready to send to your iPhone" : active ? "Preparing this book" : held === "thermal" ? "Preparing is waiting" : "Prepare this book on your Mac"}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
        {complete
          ? `Every sentence is stored in ${voiceName}'s voice. Send the book to your iPhone with AirDrop, or save it to iCloud Drive and open it from the Files app there. It plays straight away, offline, with no work for the iPhone.`
          : held === "thermal"
            ? "Your Mac is very warm, so preparing rests until it cools down. It carries on by itself."
            : active
              ? "Keep this book open. Your Mac stays awake until it's done (the screen may still turn off)."
              : `Your Mac makes every sentence in ${voiceName}'s voice at full speed, much faster than an iPhone. Then send the book to your iPhone, where it plays with no waiting and no battery spent on the voice.`}
      </p>
      <div className="mt-4 flex items-center gap-3">
        <Progress value={pct} aria-label="Prepared" />
        <span className="w-10 text-right text-xs text-muted-foreground tabular-nums">{pct}%</span>
      </div>
      {!complete && total > 0 && (
        <p className="mt-2 text-xs text-muted-foreground tabular-nums" data-testid="prepare-status">
          {done.toLocaleString()} of {total.toLocaleString()} sentences
          {active ? (etaSeconds !== undefined && etaSeconds > 0 ? ` · about ${formatDuration(etaSeconds / 60)} left` : " · measuring speed…") : ""}
          {active && speed ? ` · ${speed >= 10 ? Math.round(speed) : speed.toFixed(1)}× faster than listening` : ""}
        </p>
      )}
      {!complete && held !== "thermal" && (
        <div className="mt-4">
          {active ? (
            <Button variant="outline" size="sm" onClick={() => nativeNarration.stopPreparing(bookId)}>
              <PauseIcon />
              Pause
            </Button>
          ) : (
            <Button size="sm" onClick={() => nativeNarration.prepareBook(bookId)}>
              <ZapIcon />
              {done > 0 ? "Continue preparing" : "Prepare whole book now"}
            </Button>
          )}
        </div>
      )}
      {done > 0 && (
        <div className="mt-4 border-t pt-4">
          {!complete && (
            <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
              {pct}% is prepared. If you send it now, your iPhone makes the rest itself as you listen.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={sendRef}
              size="sm"
              variant={complete ? "default" : "outline"}
              disabled={Boolean(exporting)}
              onClick={() => void sendToIPhone(bookId, sendRef.current, "share")}
            >
              <SendIcon />
              Send to iPhone
            </Button>
            <Button size="sm" variant="quiet" disabled={Boolean(exporting)} onClick={() => void sendToIPhone(bookId, null, "save")}>
              <FolderDownIcon />
              Save to a folder…
            </Button>
          </div>
          {exporting ? (
            <p className="mt-2 text-xs text-muted-foreground tabular-nums">Making the book file… {exportPct}%</p>
          ) : last ? (
            <p className="mt-2 truncate text-xs text-muted-foreground" title={last.name}>
              {last.name} · {formatBytes(last.bytes)}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
