/// <reference lib="webworker" />
/**
 * FAKE_KOKORO_SHIM: test-only stand-in for lib/tts/kokoro/kokoro.worker.ts.
 *
 * Speaks the same protocol as the real worker but, instead of running the
 * voice model, returns a real MP3 (same encoder settings: mono, 24 kHz,
 * 64 kbps) of a tone whose length is proportional to the sentence. Delays,
 * failures and hangs are controlled from the page through a BroadcastChannel,
 * so the e2e script can simulate a slow or stuck voice.
 *
 * Only the `build:pwa-fake` build uses it (see vite.config.mts); the
 * production build is checked to contain no trace of it.
 */
import { Mp3Encoder } from "@breezystack/lamejs";

interface FakeConfig {
  /** Time to "load the model". */
  initMs: number;
  /** Time to "generate" each sentence. */
  synthMs: number;
  /** Seconds of audio per character of text. */
  secsPerChar: number;
  /** Swallow every synth request from now on (a hung worker; only a restart helps). */
  hang: boolean;
  /** Hold requests until cleared (a worker the system suspended, e.g. a locked phone). */
  pause: boolean;
  /** Fail model loading. */
  failInit: boolean;
}

let config: FakeConfig = { initMs: 300, synthMs: 120, secsPerChar: 0.03, hang: false, pause: false, failInit: false };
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

async function init(device: string) {
  for (let i = 0; i < 20 && !gotConfig; i++) await sleep(20);
  for (let k = 1; k <= 4; k++) {
    await sleep(config.initMs / 4);
    post({ type: "progress", loaded: k * 25, total: 100 });
  }
  if (config.failInit) throw new Error("fake init failure");
  post({ type: "ready", device, dtype: "fake" });
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function tone(text: string): { mp3: Uint8Array; duration: number } {
  const rate = 24000;
  const duration = Math.max(0.4, text.length * config.secsPerChar);
  const n = Math.round(duration * rate);
  const freq = 180 + (hash(text) % 12) * 25;
  const pcm = new Int16Array(n);
  const fade = Math.round(rate * 0.02);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / fade, (n - i) / fade);
    pcm[i] = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 6000 * env);
  }
  const enc = new Mp3Encoder(1, rate, 64);
  const parts: Uint8Array[] = [];
  for (let i = 0; i < n; i += 9216) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + 9216));
    if (out.length) parts.push(new Uint8Array(out));
  }
  const end = enc.flush();
  if (end.length) parts.push(new Uint8Array(end));
  const mp3 = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let off = 0;
  for (const p of parts) {
    mp3.set(p, off);
    off += p.length;
  }
  return { mp3, duration };
}

/**
 * Kokoro-style durations for the fake clip, like the timestamped model gives:
 * one token per letter (a placeholder phoneme), a space token between words,
 * punctuation tokens, BOS/EOS; frames spread over the tone's length. Lets the
 * e2e test exercise the real word-timing path.
 */
function fakeTiming(text: string, duration: number) {
  const ids: number[] = [0];
  for (const ch of text) {
    if (/\s/.test(ch)) ids.push(16);
    else if (/[,.;:!?]/.test(ch)) ids.push(3);
    else ids.push(43 + (ch.toLowerCase().charCodeAt(0) % 26));
  }
  ids.push(0);
  const frames = Math.max(ids.length, Math.round(duration * 40));
  const dur = ids.map(() => Math.floor(frames / ids.length));
  const samples = Math.round(duration * 24000);
  return { v: 1, sr: 24000, parts: [{ at: 1105, spf: samples / dur.reduce((a, b) => a + b, 0), ids, dur }] };
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data as { type: "init"; device: string } | { type: "synth"; id: number; text: string; voice: string };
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
    if (config.hang) {
      channel.postMessage({ type: "hung", id: msg.id, text: msg.text.slice(0, 40) });
      return; // never answer: a stuck worker
    }
    const started = performance.now();
    await sleep(config.synthMs);
    const { mp3, duration } = tone(msg.text);
    synthCount++;
    channel.postMessage({ type: "synth", n: synthCount, chars: msg.text.length });
    post({ type: "audio", id: msg.id, mp3: mp3.buffer, duration, ms: performance.now() - started, timing: fakeTiming(msg.text, duration) }, [mp3.buffer]);
  }
};
