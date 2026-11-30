/// <reference lib="webworker" />
/**
 * Kokoro worker: runs the open-source Kokoro-82M voice model (Apache-2.0) on
 * this device and returns each sentence as a compressed MP3 clip.
 *
 * Runs off the main thread so scrolling and the player stay smooth while the
 * next sentences are being generated. Audio is always generated at 1× speed;
 * the player changes speed at playback time, so one clip serves every speed.
 */
import { KokoroTTS } from "kokoro-js";
import { Mp3Encoder } from "@breezystack/lamejs";

type InMsg =
  | { type: "init"; device: "webgpu" | "wasm"; dtype: "fp32" | "q8" }
  | { type: "synth"; id: number; text: string; voice: string };

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
let tts: KokoroTTS | null = null;
let initializing: Promise<void> | null = null;

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

async function init(device: "webgpu" | "wasm", dtype: "fp32" | "q8") {
  const files = new Map<string, { loaded: number; total: number }>();
  tts = await KokoroTTS.from_pretrained(MODEL_ID, {
    dtype,
    device,
    progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status === "progress" && p.file && p.total) {
        files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        post({ type: "progress", loaded, total });
      }
    },
  });
  // Warm up so the first real sentence isn't slowed by shader / kernel compilation.
  await tts.generate("Ready.", { voice: "af_heart" });
  post({ type: "ready", device, dtype });
}

function encodeMp3(samples: Float32Array, sampleRate: number): Uint8Array {
  const enc = new Mp3Encoder(1, sampleRate, 64);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const chunks: Uint8Array[] = [];
  const block = 1152 * 8;
  for (let i = 0; i < pcm.length; i += block) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + block));
    if (out.length) chunks.push(new Uint8Array(out));
  }
  const end = enc.flush();
  if (end.length) chunks.push(new Uint8Array(end));
  const size = chunks.reduce((n, c) => n + c.length, 0);
  const merged = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}

/** Kokoro pads clips with silence; trim most of it so sentences flow (the player adds its own pauses). */
function trimSilence(a: Float32Array, sampleRate: number): Float32Array {
  const threshold = 0.006;
  const keep = Math.round(sampleRate * 0.06);
  let start = 0;
  while (start < a.length && Math.abs(a[start]) < threshold) start++;
  let end = a.length - 1;
  while (end > start && Math.abs(a[end]) < threshold) end--;
  return a.subarray(Math.max(0, start - keep), Math.min(a.length, end + keep * 2));
}

self.onmessage = async (e: MessageEvent<InMsg>) => {
  const msg = e.data;
  if (msg.type === "init") {
    initializing ??= init(msg.device, msg.dtype).catch((err: unknown) => {
      initializing = null;
      tts = null;
      post({ type: "init-error", message: err instanceof Error ? err.message : String(err) });
    });
    return;
  }
  if (msg.type === "synth") {
    try {
      if (initializing) await initializing;
      if (!tts) throw new Error("The narrator voice isn't loaded.");
      const started = performance.now();
      const raw = await tts.generate(msg.text, { voice: msg.voice as never, speed: 1 });
      const samples = trimSilence(raw.audio as Float32Array, raw.sampling_rate);
      const mp3 = encodeMp3(samples, raw.sampling_rate);
      const duration = samples.length / raw.sampling_rate;
      post({ type: "audio", id: msg.id, mp3: mp3.buffer, duration, ms: performance.now() - started }, [mp3.buffer]);
    } catch (err) {
      post({ type: "synth-error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
};
