/// <reference lib="webworker" />
/**
 * FAKE_KOKORO_SHIM: test-only stand-in for lib/tts/kokoro/kokoro.worker.ts.
 *
 * Speaks the same protocol as the real worker and runs the same code on what
 * comes out of the model (lib/tts/kokoro/speak-passage.ts: cutting a passage
 * into sentences, falling back to single sentences, MP3). Only the model is
 * fake: it returns a tone for every sound, silence for spaces and punctuation,
 * and how many frames each token lasted, like the timestamped Kokoro does.
 * Delays, failures and hangs are controlled from the page through a
 * BroadcastChannel, so the e2e script can simulate a slow, stuck or odd voice.
 *
 * Only the `build:pwa-fake` build uses it (see vite.config.mts); the
 * production build is checked to contain no trace of it.
 */
import type { Passage } from "@/lib/tts/passages";
import { encodeClip } from "@/lib/tts/kokoro/encode-clip";
import { speakPassage, type RunModel } from "@/lib/tts/kokoro/speak-passage";

interface FakeConfig {
  /** Time to "load the model". */
  initMs: number;
  /** Time to "generate" each passage. */
  synthMs: number;
  /** Pace: seconds of audio per character, roughly (0.03 = two frames per sound). */
  secsPerChar: number;
  /** Swallow every synth request from now on (a hung worker; only a restart helps). */
  hang: boolean;
  /** Hold requests until cleared (a worker the system suspended, e.g. a locked phone). */
  pause: boolean;
  /** Fail model loading. */
  failInit: boolean;
  /** What the model says about durations: right, none at all (the older model), or ones that don't fit. */
  durations: "ok" | "none" | "wrong";
}

let config: FakeConfig = { initMs: 300, synthMs: 120, secsPerChar: 0.03, hang: false, pause: false, failInit: false, durations: "ok" };
let gotConfig = false;
const channel = new BroadcastChannel("narrate-fake-kokoro");
channel.onmessage = (e: MessageEvent) => {
  const m = e.data as { type?: string; config?: Partial<FakeConfig> };
  if (m?.type === "config" && m.config) {
    config = { ...config, ...m.config };
    gotConfig = true;
  }
};
channel.postMessage({ type: "hello" });

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ready: Promise<void> | null = null;
let synthCount = 0;
let passes = 0;

async function init(device: string) {
  for (let i = 0; i < 20 && !gotConfig; i++) await sleep(20);
  for (let k = 1; k <= 4; k++) {
    await sleep(config.initMs / 4);
    post({ type: "progress", loaded: k * 25, total: 100 });
  }
  if (config.failInit) throw new Error("fake init failure");
  post({ type: "ready", device, dtype: "fake" });
}

const RATE = 24000;
const FRAME = 600;
const BOUNDARY_FRAMES = 8;

const fakeModel: RunModel = async (ids) => {
  passes++;
  const scale = config.secsPerChar / 0.03;
  const frames = ids.map((id) => (id === 0 ? BOUNDARY_FRAMES : Math.max(1, Math.round((id === 16 ? 1 : id <= 15 ? 8 : 2) * scale))));
  const samples = new Float32Array(frames.reduce((a, b) => a + b, 0) * FRAME);
  const freq = 180 + (ids.reduce((h, id) => (h * 31 + id) % 9973, 7) % 12) * 25;
  let at = 0;
  frames.forEach((n, k) => {
    const len = n * FRAME;
    if (ids[k] > 16) for (let i = at; i < at + len; i++) samples[i] = Math.sin((2 * Math.PI * freq * i) / RATE) * 0.18;
    at += len;
  });
  return { samples, sampleRate: RATE, durations: config.durations === "none" ? null : config.durations === "wrong" ? frames.slice(1) : frames };
};

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data as { type: "init"; device: string } | { type: "synth"; id: number; passage: Passage; voice: string };
  if (msg.type === "init") {
    ready ??= init(msg.device).catch((err: unknown) => {
      ready = null;
      post({ type: "init-error", message: err instanceof Error ? err.message : String(err) });
    });
    return;
  }
  if (msg.type === "synth") {
    if (ready) await ready;
    while (config.pause) await sleep(50);
    const { passage, voice } = msg;
    const about = { id: msg.id, key: passage.key, voice, starter: Boolean(passage.starter), sentences: passage.sentences.map((s) => s.index) };
    if (config.hang) {
      channel.postMessage({ type: "hung", ...about });
      return; // never answer: a stuck worker
    }
    const started = performance.now();
    await sleep(config.synthMs);
    const before = passes;
    const spoken = await speakPassage(passage, fakeModel, { canSplit: config.durations !== "none", onStep: () => post({ type: "alive" }) });
    const clips = spoken.clips.map(encodeClip);
    synthCount++;
    channel.postMessage({ type: "synth", n: synthCount, ...about, passes: passes - before, apart: spoken.apart ?? null, clips: clips.length });
    post(
      { type: "audio", id: msg.id, clips, ms: performance.now() - started, apart: spoken.apart },
      clips.map((c) => c.mp3.buffer as ArrayBuffer),
    );
  }
};
