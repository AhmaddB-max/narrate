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

/**
 * The timestamped export of Kokoro v1.0 returns, next to the audio, how many
 * frames each phoneme lasts (Kokoro's duration predictor), which is what the
 * word-by-word highlight is timed from (see lib/tts/timing.ts). Same weights,
 * same files and sizes as the plain export. If it can't be fetched (offline
 * with only the older model stored), the older model still works, with
 * estimated word timing.
 */
const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX-timestamped";
const FALLBACK_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
/** LAME (lamejs) puts 1105 samples of encoder + decoder delay before the audio at 24 kHz; measured with ffmpeg. */
const MP3_DELAY_SAMPLES = 1105;
let tts: KokoroTTS | null = null;
let initializing: Promise<void> | null = null;
/** Token ids and frame durations of the last model run (set by the wrapper in `instrument`). */
let captured: { ids: number[]; dur: number[] } | null = null;

type TensorLike = { data: ArrayLike<number | bigint> };
/** Watch the model's outputs for the `durations` tensor (kokoro-js itself only reads the waveform). */
function instrument(t: KokoroTTS) {
  const model = t.model as unknown as (inputs: Record<string, unknown>) => Promise<Record<string, TensorLike | undefined>>;
  const wrapped = async (inputs: Record<string, unknown>) => {
    const out = await model(inputs);
    const d = out.durations ?? out.duration;
    const ids = inputs.input_ids as TensorLike | undefined;
    captured = d && ids ? { ids: Array.from(ids.data, Number), dur: Array.from(d.data, Number) } : null;
    return out;
  };
  (t as unknown as { model: unknown }).model = wrapped;
}

/** Free the space of the older model's files once the timestamped one is in place. */
async function forgetOldModel() {
  try {
    const cache = await caches.open("transformers-cache");
    for (const req of await cache.keys()) if (req.url.includes(`/${FALLBACK_MODEL_ID}/`)) await cache.delete(req);
  } catch {
    // No Cache Storage here; nothing to free.
  }
}

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

async function init(device: "webgpu" | "wasm", dtype: "fp32" | "q8") {
  const files = new Map<string, { loaded: number; total: number }>();
  const load = (id: string) =>
    KokoroTTS.from_pretrained(id, {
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
  let timestamped = true;
  try {
    tts = await load(MODEL_ID);
  } catch (err) {
    timestamped = false;
    files.clear();
    tts = await load(FALLBACK_MODEL_ID).catch(() => {
      throw err;
    });
  }
  instrument(tts);
  if (timestamped) void forgetOldModel();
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
function trimSilence(a: Float32Array, sampleRate: number): { samples: Float32Array; from: number } {
  const threshold = 0.006;
  const keep = Math.round(sampleRate * 0.06);
  let start = 0;
  while (start < a.length && Math.abs(a[start]) < threshold) start++;
  let end = a.length - 1;
  while (end > start && Math.abs(a[end]) < threshold) end--;
  const from = Math.max(0, start - keep);
  return { samples: a.subarray(from, Math.min(a.length, end + keep * 2)), from };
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
      captured = null;
      const raw = await tts.generate(msg.text, { voice: msg.voice as never, speed: 1 });
      const audio = raw.audio as Float32Array;
      const { samples, from } = trimSilence(audio, raw.sampling_rate);
      const mp3 = encodeMp3(samples, raw.sampling_rate);
      const duration = samples.length / raw.sampling_rate;
      // Where each phoneme lands in the stored MP3: frames → samples, minus what was trimmed, plus the MP3 delay.
      const run = captured as { ids: number[]; dur: number[] } | null;
      const frames = run ? run.dur.reduce((x, y) => x + y, 0) : 0;
      const timing =
        run && run.ids.length === run.dur.length && frames > 0
          ? { v: 1, sr: raw.sampling_rate, parts: [{ at: MP3_DELAY_SAMPLES - from, spf: audio.length / frames, ids: run.ids, dur: run.dur }] }
          : null;
      post({ type: "audio", id: msg.id, mp3: mp3.buffer, duration, ms: performance.now() - started, timing }, [mp3.buffer]);
    } catch (err) {
      post({ type: "synth-error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
};
