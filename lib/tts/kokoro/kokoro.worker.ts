/// <reference lib="webworker" />
/**
 * Kokoro worker: runs the open-source Kokoro-82M voice model (Apache-2.0) on
 * this device. It gets passages (a few sentences as phonemes, see
 * ../passages.ts) and returns one compressed MP3 clip per sentence.
 *
 * Runs off the main thread so scrolling and the player stay smooth while the
 * next passages are being generated. The player changes speed at playback
 * time, so one clip serves every speed.
 *
 * The model is driven through Transformers.js directly, exactly the way
 * kokoro-js 1.2.1 (`generate_from_ids`) does it. kokoro-js itself isn't
 * loaded: all it would add is its own text-to-phoneme step (espeak-ng, 1.3 MB)
 * and a fixed list of voices that rules out blends.
 */
import { StyleTextToSpeech2Model, Tensor } from "@huggingface/transformers";
import type { Passage } from "../passages";
import { encodePhonemes } from "../timing";
import { encodeClip } from "./encode-clip";
import { speakPassage, type RunModel } from "./speak-passage";
import { blendMelody, STYLE_SIZE, voiceMix } from "./voices";

type InMsg =
  | { type: "init"; device: "webgpu" | "wasm"; dtype: "fp32" | "q8" }
  | { type: "synth"; id: number; passage: Passage; voice: string };

/**
 * The timestamped export of Kokoro v1.0 returns, next to the audio, how many
 * frames each phoneme lasts (Kokoro's duration predictor). That is what a
 * passage is cut into sentences by, and what the word-by-word highlight is
 * timed from. Same weights, same files and sizes as the plain export. If it
 * can't be fetched (offline with only the older model stored), the older model
 * still works: sentences are then spoken one by one, with estimated word timing.
 */
const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX-timestamped";
const FALLBACK_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
/** Where voices come from and are kept: the same address and cache as kokoro-js, so voices already on the device are found. */
const VOICE_URL = (name: string) => `https://huggingface.co/${FALLBACK_MODEL_ID}/resolve/main/voices/${name}.bin`;
const VOICE_CACHE = "kokoro-voices";
const SAMPLE_RATE = 24000;

type TensorLike = { data: ArrayLike<number | bigint> };
type Model = (inputs: Record<string, unknown>) => Promise<Record<string, TensorLike | undefined>>;
let model: Model | null = null;
let hasDurations = false;
let initializing: Promise<void> | null = null;

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

/** Free the space of the older model's files once the timestamped one is in place (its voices stay: both use them). */
async function forgetOldModel() {
  try {
    const cache = await caches.open("transformers-cache");
    for (const req of await cache.keys()) if (req.url.includes(`/${FALLBACK_MODEL_ID}/`)) await cache.delete(req);
  } catch {
    // No Cache Storage here; nothing to free.
  }
}

// ── Voices ─────────────────────────────────────────────────────────────────

const tables = new Map<string, Promise<Float32Array>>();

async function fetchVoice(name: string): Promise<Float32Array> {
  const url = VOICE_URL(name);
  const cache = await caches.open(VOICE_CACHE).catch(() => null);
  const stored = await cache?.match(url).catch(() => undefined);
  if (stored) return new Float32Array(await stored.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The voice couldn't be downloaded (${res.status}).`);
  const data = await res.arrayBuffer();
  await cache?.put(url, new Response(data, { headers: res.headers })).catch(() => {});
  return new Float32Array(data);
}

/** A voice's style table (rows of 256 numbers), blended if the id says so. A failed download is tried again next time. */
function styleTable(voice: string): Promise<Float32Array> {
  let p = tables.get(voice);
  if (!p) {
    const { base, melody } = voiceMix(voice);
    p = melody ? Promise.all([styleTable(base), styleTable(melody.from)]).then(([own, other]) => blendMelody(own, other, melody.share)) : fetchVoice(base);
    tables.set(voice, p);
    p.catch(() => tables.delete(voice));
  }
  return p;
}

// ── Model ──────────────────────────────────────────────────────────────────

async function runWith(voice: string): Promise<RunModel> {
  const table = await styleTable(voice);
  const rows = Math.floor(table.length / STYLE_SIZE);
  return async (ids, row, speed) => {
    if (!model) throw new Error("The narrator voice isn't loaded.");
    const at = Math.min(Math.max(0, row), rows - 1) * STYLE_SIZE;
    const out = await model({
      input_ids: new Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
      style: new Tensor("float32", table.slice(at, at + STYLE_SIZE), [1, STYLE_SIZE]),
      speed: new Tensor("float32", new Float32Array([speed]), [1]),
    });
    const durations = out.durations ?? out.duration;
    return { samples: out.waveform!.data as unknown as Float32Array, sampleRate: SAMPLE_RATE, durations: durations ? Array.from(durations.data, Number) : null };
  };
}

async function init(device: "webgpu" | "wasm", dtype: "fp32" | "q8") {
  const files = new Map<string, { loaded: number; total: number }>();
  const load = async (id: string) =>
    (await StyleTextToSpeech2Model.from_pretrained(id, {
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
    })) as unknown as Model;
  let timestamped = true;
  try {
    model = await load(MODEL_ID);
  } catch (err) {
    timestamped = false;
    files.clear();
    model = await load(FALLBACK_MODEL_ID).catch(() => {
      throw err;
    });
  }
  // Warm up so the first real passage isn't slowed by shader / kernel compilation ("Ready.").
  const warm = await (await runWith("af_heart"))([0, ...encodePhonemes("ɹˈɛdi."), 0], 7, 1);
  hasDurations = warm.durations !== null;
  if (timestamped) void forgetOldModel();
  post({ type: "ready", device, dtype, durations: hasDurations });
}

self.onmessage = async (e: MessageEvent<InMsg>) => {
  const msg = e.data;
  if (msg.type === "init") {
    initializing ??= init(msg.device, msg.dtype).catch((err: unknown) => {
      initializing = null;
      model = null;
      post({ type: "init-error", message: err instanceof Error ? err.message : String(err) });
    });
    return;
  }
  if (msg.type === "synth") {
    try {
      if (initializing) await initializing;
      if (!model) throw new Error("The narrator voice isn't loaded.");
      const started = performance.now();
      const run = await runWith(msg.voice);
      const spoken = await speakPassage(msg.passage, run, { canSplit: hasDurations, onStep: () => post({ type: "alive" }) });
      const clips = spoken.clips.map(encodeClip);
      post(
        { type: "audio", id: msg.id, clips, ms: performance.now() - started, apart: spoken.apart },
        clips.map((c) => c.mp3.buffer as ArrayBuffer),
      );
    } catch (err) {
      post({ type: "synth-error", id: msg.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
};
