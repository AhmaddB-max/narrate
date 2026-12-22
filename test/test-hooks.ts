/**
 * Test-only: exposes the app's stores and a playback log to the e2e script
 * (scripts/e2e-playback.mjs) as window.__narrateTest, and answers the fake
 * voice worker's requests for its settings. Injected only into the
 * `build:pwa-fake` build (see vite.config.mts).
 */
import { diagnosticsReport } from "@/lib/diagnostics";
import { usePowerStore } from "@/lib/platform/battery";
import { usePlayerStore } from "@/lib/store/player-store";
import { usePronunciationStore } from "@/lib/store/pronunciation-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import { sharedAudio } from "@/lib/tts/audio-element";
import { narrator } from "@/lib/tts/controller";
import { useKokoroStore } from "@/lib/tts/kokoro/engine";
import { useOfflineStore } from "@/lib/tts/kokoro/offline";
import { energySnapshot } from "@/lib/tts/energy";
import { setBufferOverride } from "@/lib/tts/power-policy";

type FakeConfig = Record<string, unknown>;

const channel = new BroadcastChannel("narrate-fake-kokoro");
let fakeConfig: FakeConfig = (window as unknown as { __fakeConfig?: FakeConfig }).__fakeConfig ?? {};
const workerLog: unknown[] = [];
channel.onmessage = (e: MessageEvent) => {
  const m = e.data as { type?: string };
  if (m?.type === "hello") channel.postMessage({ type: "config", config: fakeConfig });
  else workerLog.push({ t: performance.now(), ...m });
  if (workerLog.length > 2000) workerLog.splice(0, 1000);
};

/** What happened, when (performance.now() ms). */
const log: Array<Record<string, unknown>> = [];
const t0 = performance.now();
const push = (e: Record<string, unknown>) => {
  log.push({ t: Math.round(performance.now() - t0), ...e });
  if (log.length > 20000) log.splice(0, 5000);
};

const audio = sharedAudio();
let srcSets = 0;
const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src")!;
Object.defineProperty(audio, "src", {
  configurable: true,
  get() {
    return desc.get!.call(this);
  },
  set(v: string) {
    srcSets++;
    push({ e: "src", n: srcSets });
    desc.set!.call(this, v);
  },
});
for (const ev of ["play", "playing", "pause", "ended", "waiting", "stalled", "error"]) {
  audio.addEventListener(ev, () => push({ e: `audio:${ev}`, ct: Number(audio.currentTime.toFixed(2)), dur: Number((audio.duration || 0).toFixed(2)), loop: audio.loop }));
}
usePlayerStore.subscribe((s, prev) => {
  if (s.index !== prev.index || s.status !== prev.status) push({ e: "player", index: s.index, status: s.status });
});

Object.assign(window, {
  __narrateTest: {
    player: usePlayerStore,
    settings: useSettingsStore,
    pronunciations: usePronunciationStore,
    kokoro: useKokoroStore,
    offline: useOfflineStore,
    narrator,
    audio,
    log,
    workerLog,
    srcSets: () => srcSets,
    diagnostics: diagnosticsReport,
    energy: energySnapshot,
    power: usePowerStore,
    setBufferOverride,
    setFake(patch: FakeConfig) {
      fakeConfig = { ...fakeConfig, ...patch };
      channel.postMessage({ type: "config", config: fakeConfig });
    },
  },
});
