"use client";

import { create } from "zustand";
import { logDiag, logSynth, registerDiagnosticsContext } from "@/lib/diagnostics";
import { isWebKit } from "@/lib/platform/webkit";
import { useSettingsStore } from "@/lib/store/settings-store";
import type { Passage } from "../passages";
import { clipKeyOf } from "../passages";
import { clipKey, putClips } from "./clip-cache";
import { noteGeneration, noteReload, registerEnergyProbe } from "../energy";
import { restAfterMs, shouldRecycle, StrainMeter, type Strain } from "../power-policy";
import type { ClipTiming } from "../timing";
import type { EncodedClip } from "./encode-clip";

/**
 * Main-thread side of the on-device narrator: starts the worker, downloads the
 * model once (the browser keeps it for offline use), and runs a priority
 * queue so the passage you're about to hear always jumps ahead of
 * background "save for offline" work.
 *
 * Work is done per passage (a few sentences spoken in one go, ../passages.ts);
 * each gives one clip per sentence. The same passage is never made twice at
 * once: whoever asks for it while it's queued or being made shares the result.
 */

export type ModelStatus = "idle" | "downloading" | "warming" | "ready" | "error";

interface KokoroState {
  status: ModelStatus;
  /** 0–1 while downloading */
  progress: number;
  device?: "webgpu" | "wasm";
  error?: string;
  /** Seconds of audio produced per second of work (>1 means faster than real time). */
  speed?: number;
}

export const useKokoroStore = create<KokoroState>(() => ({ status: "idle", progress: 0 }));

/** Approximate one-time download, for the settings screen. */
export function expectedDownloadMB(device: "webgpu" | "wasm"): number {
  return device === "webgpu" ? 330 : 95;
}

export const PRIORITY = { now: 0, soon: 1, background: 2 } as const;

/** One sentence's audio, fresh from the voice. */
export interface MadeClip {
  key: string;
  blob: Blob;
  timing: ClipTiming;
}

export interface PassageRequest {
  bookId: string;
  voice: string;
  passage: Passage;
  /** Keep the audio on the device (regular passages), or only hand it over (starters, samples). */
  store: boolean;
  priority: number;
  /** Who is asking; `release` takes the request back. */
  owner: string;
}

interface Job {
  id: number;
  key: string;
  bookId: string;
  passage: Passage;
  voice: string;
  store: boolean;
  /** Everyone waiting for it, and how urgently. */
  owners: Map<string, number>;
  resolve: (clips: MadeClip[]) => void;
  reject: (e: Error) => void;
}

/** As urgent as its most urgent owner. */
const urgency = (job: Job): number => Math.min(PRIORITY.background, ...job.owners.values());

/** One key per piece of work: the same book, voice and passage. */
export function passageKey(bookId: string, voice: string, passage: Passage): string {
  return clipKey(bookId, voice, passage.key);
}

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
let readyResolve: (() => void) | null = null;
let readyReject: ((e: Error) => void) | null = null;
let triedWasm = false;
let nextId = 1;
let running: Job | null = null;
const queue: Job[] = [];
const inflight = new Map<string, Promise<MadeClip[]>>();
const jobsByKey = new Map<string, Job>();

/*
 * Keeping the machine responsive.
 *
 * On the graphics chip, every passage has a different length, and the model
 * runtime keeps buffers for each shape it has seen. Over a long listening
 * session that memory only grows, and on Macs and iPhones graphics memory is
 * the same memory everything else uses, so the whole device eventually
 * stalls. Three guards:
 *  1. Recycle: after a batch of work, quietly restart the voice worker
 *     (the model loads from local storage in a few seconds). Restarting frees
 *     everything, but each reload is itself a burst of work (heat, battery),
 *     so it happens rarely and only when the chip was resting anyway: at the
 *     start of the next read-ahead burst (see power-policy.ts shouldRecycle).
 *     The page can't measure the graphics memory the runtime holds, so the
 *     limit is a count of sentences.
 *  2. Pace: read-ahead work rests between passages so the chip is never
 *     pinned at 100% and the screen keeps drawing; rests grow when sentences
 *     take far longer than usual (a warm or busy device, power-policy.ts).
 *  3. Watchdog: if one passage takes absurdly long the chip is in trouble;
 *     stop it and carry on with the processor instead.
 */
const RECYCLE_AFTER = { webgpu: 96, wasm: 400 } as const;
/** Allowed per pass: a fixed part, plus this much per second of audio it makes. */
const WATCHDOG_MS = { webgpu: 20_000, wasm: 90_000 } as const;
const WATCHDOG_MS_PER_SEC = { webgpu: 2_000, wasm: 10_000 } as const;
let currentDevice: "webgpu" | "wasm" = "wasm";
let clipsSinceStart = 0;
let restarting = false;
let quietStart = false;
let watchdog: ReturnType<typeof setTimeout> | null = null;
let restTimer: ReturnType<typeof setTimeout> | null = null;
/** When the worker last said anything (progress, ready, a clip): proof of life for the player's watchdog. */
let lastActivityAt = 0;
let runningSince = 0;
/** When the last sentence finished (for "was the chip resting?"). */
let lastJobEndAt = 0;
let crashes: number[] = [];
let loadedOnce = false;
const strain = new StrainMeter();

/** How strained the device seems (0 normal, 1 slow, 2 very slow): rests and read-ahead adapt to it. */
export function currentStrain(): Strain {
  return strain.level;
}

async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return Boolean(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

/**
 * Where the model should run. "Automatic" means the processor on Apple's
 * WebKit (every iPhone browser, Safari on the Mac), whose graphics-chip path
 * is the likeliest thing to hang the whole device, and the graphics chip
 * elsewhere when there is one. The person can override it in Settings.
 */
export async function pickDevice(): Promise<"webgpu" | "wasm"> {
  const pref = useSettingsStore.getState().narratorDevice;
  if (pref === "cpu") return "wasm";
  if (pref === "auto" && isWebKit()) return "wasm";
  return (await hasWebGPU()) ? "webgpu" : "wasm";
}

registerDiagnosticsContext("Narrator", () => {
  const s = useKokoroStore.getState();
  return {
    status: s.status,
    device: s.device ?? currentDevice,
    speed: s.speed ? Number(s.speed.toFixed(2)) : undefined,
    pref: useSettingsStore.getState().narratorDevice,
    webkit: isWebKit(),
    queued: queue.length,
    running: Boolean(running),
    clipsSinceStart,
    silentForMs: lastActivityAt ? Math.round(performance.now() - lastActivityAt) : null,
  };
});
registerEnergyProbe("engine", () => ({
  device: currentDevice,
  strain: strain.level,
  usualMsPerAudioSec: strain.baseline === null ? null : Math.round(strain.baseline),
  recycleAfter: RECYCLE_AFTER[currentDevice],
  sinceReload: clipsSinceStart,
}));

function clearTimers() {
  if (watchdog) clearTimeout(watchdog);
  if (restTimer) clearTimeout(restTimer);
  watchdog = restTimer = null;
}

/** Start (or restart) the worker. A quiet start reuses the stored model and doesn't change what the UI shows. */
function startWorker(device: "webgpu" | "wasm", quiet = false, reason = "start") {
  clearTimers();
  // Every start after the first reloads the model: count it (each is a burst of work).
  if (loadedOnce) noteReload(reason);
  loadedOnce = true;
  worker?.terminate();
  currentDevice = device;
  quietStart = quiet;
  clipsSinceStart = 0;
  lastActivityAt = performance.now();
  const w = new Worker(new URL("./kokoro.worker.ts", import.meta.url), { type: "module" });
  worker = w;
  if (!quiet) useKokoroStore.setState({ status: "downloading", progress: 0, device, error: undefined });
  const startedAt = performance.now();
  w.onmessage = (e: MessageEvent) => {
    if (worker !== w) return; // a message from a worker we've since replaced
    lastActivityAt = performance.now();
    const m = e.data as
      | { type: "progress"; loaded: number; total: number }
      | { type: "ready"; device: "webgpu" | "wasm" }
      | { type: "init-error"; message: string }
      | { type: "alive" }
      | { type: "audio"; id: number; clips: EncodedClip[]; ms: number; apart?: string }
      | { type: "synth-error"; id: number; message: string };
    if (m.type === "progress") {
      if (quietStart) return;
      const progress = m.total ? m.loaded / m.total : 0;
      useKokoroStore.setState({ status: progress >= 0.999 ? "warming" : "downloading", progress });
    } else if (m.type === "ready") {
      if (!quietStart || device !== useKokoroStore.getState().device) {
        logDiag("model-ready", undefined, { device: m.device, ms: Math.round(performance.now() - startedAt) });
      }
      restarting = false;
      quietStart = false;
      useKokoroStore.setState({ status: "ready", progress: 1, device: m.device });
      readyResolve?.();
      pump();
    } else if (m.type === "init-error") {
      logDiag("error", `Model failed to load on ${device}: ${m.message}`);
      restarting = false;
      if (device === "webgpu" && !triedWasm) {
        // Some GPUs/browsers can't run it; the processor path always works.
        triedWasm = true;
        startWorker("wasm", false, "graphics chip failed");
        return;
      }
      useKokoroStore.setState({ status: "error", error: m.message });
      readyReject?.(new Error("The narrator voice couldn't load. Check your connection for the one-time download."));
      ready = null;
      failQueued(new Error("The narrator voice couldn't load."));
    } else if (m.type === "alive") {
      // Speaking a passage's sentences one by one: each gets its own time.
      if (running) armWatchdog(running);
    } else if (m.type === "audio" || m.type === "synth-error") {
      if (watchdog) clearTimeout(watchdog);
      watchdog = null;
      const job = running;
      running = null;
      lastJobEndAt = performance.now();
      let restMs = 0;
      if (job && job.id === m.id) {
        jobsByKey.delete(job.key);
        if (m.type === "audio") {
          const secs = m.clips.reduce((t, c) => t + c.seconds, 0);
          clipsSinceStart += m.clips.length;
          logSynth(m.ms, secs, job.passage.tokens, currentDevice);
          const background = urgency(job) === PRIORITY.background;
          for (const c of m.clips) noteGeneration((m.ms * c.seconds) / Math.max(0.05, secs), c.seconds, background);
          if (m.apart) logDiag("passage-apart", m.apart, { sentences: m.clips.length });
          if (strain.add(m.ms, secs)) {
            logDiag("strain", strain.level ? "Generation is much slower than usual; resting longer" : "Generation is back to its usual speed", {
              level: strain.level,
              msPerAudioSec: Math.round(m.ms / Math.max(0.05, secs)),
              usual: Math.round(strain.baseline ?? 0),
            });
          }
          const speed = secs / Math.max(0.05, m.ms / 1000);
          const prev = useKokoroStore.getState().speed;
          useKokoroStore.setState({ speed: prev ? prev * 0.8 + speed * 0.2 : speed });
          const made = m.clips.map((c) => ({
            key: clipKey(job.bookId, job.voice, clipKeyOf(job.passage, c.n)),
            blob: new Blob([c.mp3 as BlobPart], { type: "audio/mpeg" }),
            timing: c.timing,
          }));
          if (job.store) void putClips(made);
          job.resolve(made);
          // The graphics chip rests about half as long as it just worked; longer when strained.
          restMs = restAfterMs(m.ms, currentDevice, strain.level);
        } else {
          logDiag("error", `Passage failed: ${m.message}`, { tokens: job.passage.tokens, sentences: job.passage.sentences.length });
          job.reject(new Error(m.message));
        }
      }
      schedulePump(restMs);
    }
  };
  w.onerror = (e) => {
    if (worker !== w) return;
    clearTimers();
    const wasReady = useKokoroStore.getState().status === "ready";
    logDiag("worker-crash", e.message || "The voice worker stopped", { device, wasReady });
    // A worker that was working and then died (e.g. the system reclaimed memory) is restarted, a few times at most.
    const now = performance.now();
    crashes = crashes.filter((t) => now - t < 5 * 60_000);
    if (wasReady && crashes.length < 3) {
      crashes.push(now);
      requeueRunning();
      restarting = true;
      startWorker(currentDevice, true, "crash");
      return;
    }
    restarting = false;
    useKokoroStore.setState({ status: "error", error: e.message || "The narrator voice stopped working." });
    readyReject?.(new Error("The narrator voice stopped working."));
    ready = null;
    if (running) {
      running.reject(new Error("The narrator voice stopped working."));
      jobsByKey.delete(running.key);
      running = null;
    }
    failQueued(new Error("The narrator voice stopped working."));
  };
  w.postMessage({ type: "init", device, dtype: device === "webgpu" ? "fp32" : "q8" });
}

/** The worker is being replaced: what it was making goes back to the front of the queue (unless nobody wants it any more). */
function requeueRunning() {
  const job = running;
  running = null;
  if (!job) return;
  if (job.owners.size) queue.unshift(job);
  else {
    jobsByKey.delete(job.key);
    job.reject(new DOMException("Cancelled", "AbortError"));
  }
}

function failQueued(err: Error) {
  for (const job of queue.splice(0)) {
    jobsByKey.delete(job.key);
    job.reject(err);
  }
}

/** Download (first time) and load the model. Safe to call repeatedly. */
export function ensureModel(): Promise<void> {
  if (ready) return ready;
  ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  void pickDevice().then((device) => startWorker(device));
  ready.catch(() => {});
  return ready;
}

function schedulePump(restMs: number) {
  if (restTimer) clearTimeout(restTimer);
  restTimer = null;
  // The sentence you're waiting for never waits for a rest.
  const urgent = queue.some((j) => urgency(j) === PRIORITY.now);
  if (restMs <= 0 || urgent) pump();
  else restTimer = setTimeout(() => {
    restTimer = null;
    pump();
  }, restMs);
}

function recycle() {
  console.info(`[narrate] refreshing the voice worker after ${clipsSinceStart} sentences`);
  logDiag("recycle", undefined, { after: clipsSinceStart, device: currentDevice });
  restarting = true;
  startWorker(currentDevice, true, "recycle");
}

function pump() {
  if (running || restarting || !worker || useKokoroStore.getState().status !== "ready") return;
  if (restTimer && !queue.some((j) => urgency(j) === PRIORITY.now)) return;
  if (restTimer) {
    clearTimeout(restTimer);
    restTimer = null;
  }
  queue.sort((a, b) => urgency(a) - urgency(b) || a.id - b.id);
  const next = queue[0];
  if (!next) return; // nothing to do: the chip rests (no eager reload here; it may never be needed)
  const level = urgency(next);
  const priority = level === PRIORITY.now ? "now" : level === PRIORITY.soon ? "soon" : "background";
  if (shouldRecycle({ made: clipsSinceStart, limit: RECYCLE_AFTER[currentDevice], priority, idleMs: performance.now() - lastJobEndAt })) {
    recycle();
    return;
  }
  const job = queue.shift()!;
  running = job;
  runningSince = performance.now();
  armWatchdog(job);
  worker.postMessage({ type: "synth", id: job.id, passage: job.passage, voice: job.voice });
}

function armWatchdog(job: Job) {
  if (watchdog) clearTimeout(watchdog);
  watchdog = setTimeout(() => {
    // The chip hung on one passage: give up on it and continue on the processor.
    console.warn("[narrate] a passage took too long; restarting the voice on the processor");
    logDiag("worker-restart", "Passage took too long; switching to the processor", { from: currentDevice, tokens: job.passage.tokens });
    watchdog = null;
    requeueRunning();
    triedWasm = true;
    restarting = true;
    startWorker("wasm", false, "watchdog");
  }, WATCHDOG_MS[currentDevice] + job.passage.seconds * WATCHDOG_MS_PER_SEC[currentDevice]);
}

/**
 * Have a passage spoken: one clip per sentence, in order. Check `isStored` first.
 * Asking for one that's already queued or being made joins it (and makes it as
 * urgent as the most urgent request).
 */
export function makePassage(req: PassageRequest): Promise<MadeClip[]> {
  const key = passageKey(req.bookId, req.voice, req.passage);
  const existing = jobsByKey.get(key);
  const shared = inflight.get(key);
  if (existing && shared) {
    existing.owners.set(req.owner, Math.min(req.priority, existing.owners.get(req.owner) ?? req.priority));
    existing.store ||= req.store;
    if (req.priority === PRIORITY.now) pump();
    return shared;
  }
  const p = new Promise<MadeClip[]>((resolve, reject) => {
    const { bookId, passage, voice, store } = req;
    const job: Job = { id: nextId++, key, bookId, passage, voice, store, owners: new Map([[req.owner, req.priority]]), resolve, reject };
    jobsByKey.set(key, job);
    queue.push(job);
  });
  inflight.set(key, p);
  p.finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  }).catch(() => {});
  ensureModel().then(pump, () => {}); // a model that can't load fails the queue (see "init-error")
  return p;
}

/** Make a request already placed (by this owner) more urgent, e.g. read-ahead the listener has now reached. */
export function hurry(key: string, owner: string, priority: number) {
  const job = jobsByKey.get(key);
  if (!job || (job.owners.get(owner) ?? Infinity) <= priority) return;
  job.owners.set(owner, priority);
  if (priority === PRIORITY.now) pump();
}

/** Is this passage being generated right now? */
export function isBeingMade(key: string): boolean {
  return running?.key === key;
}

/**
 * Take back an owner's requests: work nobody else wants is dropped (its promise rejects with
 * an AbortError), work someone else wants keeps their urgency. What's being generated right
 * now is finished.
 */
export function release(owner: string) {
  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i];
    if (!job.owners.delete(owner) || job.owners.size) continue;
    queue.splice(i, 1);
    jobsByKey.delete(job.key);
    inflight.delete(job.key);
    job.reject(new DOMException("Cancelled", "AbortError"));
  }
}

/** Is anything the listener is waiting for (or about to hear) queued or being generated? */
export function hasForegroundWork(): boolean {
  if (running && urgency(running) < PRIORITY.background) return true;
  return queue.some((j) => urgency(j) < PRIORITY.background);
}

/** For the player's watchdog: is the voice worker alive and doing something? */
export function engineHealth() {
  return {
    status: useKokoroStore.getState().status,
    busy: Boolean(running) || restarting,
    /** ms since the worker last sent anything */
    silentForMs: lastActivityAt ? performance.now() - lastActivityAt : Infinity,
    runningForMs: running ? performance.now() - runningSince : 0,
    /** Seconds of audio the pass being generated will give. */
    runningSeconds: running?.passage.seconds ?? 0,
  };
}

/**
 * Throw away the worker and start a fresh one (the model reloads from local
 * storage). Whatever it was generating goes back to the front of the queue.
 * Used by the player's watchdog when generation seems stuck.
 */
export function restartWorker(reason: string) {
  if (!worker || !ready) return;
  logDiag("worker-restart", reason, { device: currentDevice, queued: queue.length });
  requeueRunning();
  restarting = true;
  startWorker(currentDevice, useKokoroStore.getState().status === "ready", "stuck");
}

/** The "Voice runs on" setting changed: move the model if it's already loaded somewhere else. */
export function applyDevicePreference() {
  if (!worker || !ready) return;
  triedWasm = false;
  void pickDevice().then((device) => {
    if (!worker || device === currentDevice) return;
    logDiag("device-change", undefined, { from: currentDevice, to: device });
    requeueRunning();
    restarting = true;
    startWorker(device, false, "device change");
  });
}
