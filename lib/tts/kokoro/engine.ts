"use client";

import { create } from "zustand";
import { logDiag, logSynth, registerDiagnosticsContext } from "@/lib/diagnostics";
import { isWebKit } from "@/lib/platform/webkit";
import { useSettingsStore } from "@/lib/store/settings-store";
import { getClip, putClip, putTiming } from "./clip-cache";
import type { ClipTiming } from "../timing";

/**
 * Main-thread side of the on-device narrator: starts the worker, downloads the
 * model once (the browser keeps it for offline use), and runs a priority
 * queue so the sentence you're about to hear always jumps ahead of
 * background "save for offline" work.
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

interface Job {
  id: number;
  key: string;
  text: string;
  voice: string;
  priority: number;
  resolve: (b: Blob) => void;
  reject: (e: Error) => void;
}

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
let readyResolve: (() => void) | null = null;
let readyReject: ((e: Error) => void) | null = null;
let triedWasm = false;
let nextId = 1;
let running: Job | null = null;
const queue: Job[] = [];
const inflight = new Map<string, Promise<Blob>>();
const jobsByKey = new Map<string, Job>();

/*
 * Keeping the machine responsive.
 *
 * On the graphics chip, every sentence has a different length, and the model
 * runtime keeps buffers for each shape it has seen. Over a long listening
 * session that memory only grows, and on Macs and iPhones graphics memory is
 * the same memory everything else uses, so the whole device eventually
 * stalls. Three guards:
 *  1. Recycle: after a batch of sentences, quietly restart the voice worker
 *     (the model loads from local storage in a few seconds) while sentences
 *     you're about to hear are already buffered. Restarting frees everything.
 *  2. Pace: read-ahead work rests between sentences so the chip is never
 *     pinned at 100% and the screen keeps drawing.
 *  3. Watchdog: if one sentence takes absurdly long the chip is in trouble;
 *     stop it and carry on with the processor instead.
 */
const RECYCLE_AFTER = { webgpu: 24, wasm: 150 } as const;
const WATCHDOG_MS = { webgpu: 20_000, wasm: 90_000 } as const;
let currentDevice: "webgpu" | "wasm" = "wasm";
let clipsSinceStart = 0;
let restarting = false;
let quietStart = false;
let watchdog: ReturnType<typeof setTimeout> | null = null;
let restTimer: ReturnType<typeof setTimeout> | null = null;
/** When the worker last said anything (progress, ready, a clip): proof of life for the player's watchdog. */
let lastActivityAt = 0;
let runningSince = 0;
let crashes: number[] = [];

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

function clearTimers() {
  if (watchdog) clearTimeout(watchdog);
  if (restTimer) clearTimeout(restTimer);
  watchdog = restTimer = null;
}

/** Start (or restart) the worker. A quiet start reuses the stored model and doesn't change what the UI shows. */
function startWorker(device: "webgpu" | "wasm", quiet = false) {
  clearTimers();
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
      | { type: "audio"; id: number; mp3: ArrayBuffer; duration: number; ms: number; timing?: ClipTiming | null }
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
        startWorker("wasm");
        return;
      }
      useKokoroStore.setState({ status: "error", error: m.message });
      readyReject?.(new Error("The narrator voice couldn't load. Check your connection for the one-time download."));
      ready = null;
      failQueued(new Error("The narrator voice couldn't load."));
    } else if (m.type === "audio" || m.type === "synth-error") {
      if (watchdog) clearTimeout(watchdog);
      watchdog = null;
      const job = running;
      running = null;
      let restMs = 0;
      if (job && job.id === m.id) {
        jobsByKey.delete(job.key);
        if (m.type === "audio") {
          clipsSinceStart++;
          logSynth(m.ms, m.duration, job.text.length, currentDevice);
          const blob = new Blob([m.mp3], { type: "audio/mpeg" });
          const secs = m.duration / Math.max(0.05, m.ms / 1000);
          const prev = useKokoroStore.getState().speed;
          useKokoroStore.setState({ speed: prev ? prev * 0.8 + secs * 0.2 : secs });
          // Timings first, so whoever plays the clip finds them.
          const stored = m.timing ? putTiming(job.key, m.timing) : Promise.resolve();
          void putClip(job.key, blob);
          void stored.finally(() => job.resolve(blob));
          // Rest for about half as long as the chip just worked (between 0.15 and 1.5 s).
          if (currentDevice === "webgpu") restMs = Math.min(1500, Math.max(150, m.ms * 0.5));
        } else {
          logDiag("error", `Sentence failed: ${m.message}`, { chars: job.text.length });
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
      const stuck = running;
      running = null;
      if (stuck) queue.unshift(stuck);
      restarting = true;
      startWorker(currentDevice, true);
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
  const urgent = queue.some((j) => j.priority === PRIORITY.now);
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
  startWorker(currentDevice, true);
}

function pump() {
  if (running || restarting || !worker || useKokoroStore.getState().status !== "ready") return;
  if (restTimer && !queue.some((j) => j.priority === PRIORITY.now)) return;
  if (restTimer) {
    clearTimeout(restTimer);
    restTimer = null;
  }
  queue.sort((a, b) => a.priority - b.priority || a.id - b.id);
  const limit = RECYCLE_AFTER[currentDevice];
  const urgent = queue[0]?.priority === PRIORITY.now;
  // Recycle while read-ahead is buffered; if someone is waiting, allow some slack first.
  if (clipsSinceStart >= limit && (!urgent || clipsSinceStart >= limit * 2)) {
    recycle();
    return;
  }
  const job = queue.shift();
  if (!job) {
    // Idle with a used-up session: recycle now so the next burst starts fresh.
    if (clipsSinceStart >= limit) recycle();
    return;
  }
  running = job;
  runningSince = performance.now();
  watchdog = setTimeout(() => {
    // The chip hung on one sentence: give up on it and continue on the processor.
    console.warn("[narrate] a sentence took too long; restarting the voice on the processor");
    logDiag("worker-restart", "Sentence took too long; switching to the processor", { from: currentDevice, chars: running?.text.length });
    watchdog = null;
    const stuck = running;
    running = null;
    if (stuck) queue.unshift(stuck);
    triedWasm = true;
    restarting = true;
    startWorker("wasm", false);
  }, WATCHDOG_MS[currentDevice]);
  worker.postMessage({ type: "synth", id: job.id, text: job.text, voice: job.voice });
}

/**
 * Get the clip for a sentence: from storage if it was made before, otherwise
 * generated now. Asking again with a higher priority promotes a queued job.
 */
export async function synthesize(key: string, text: string, voice: string, priority: number): Promise<Blob> {
  const cached = await getClip(key);
  if (cached) return cached;
  const existing = inflight.get(key);
  if (existing) {
    const job = jobsByKey.get(key);
    if (job && priority < job.priority) job.priority = priority;
    return existing;
  }
  const p = new Promise<Blob>((resolve, reject) => {
    const job: Job = { id: nextId++, key, text, voice, priority, resolve, reject };
    jobsByKey.set(key, job);
    queue.push(job);
  });
  inflight.set(key, p);
  p.finally(() => inflight.delete(key)).catch(() => {});
  await ensureModel();
  pump();
  return p;
}

/** Move a queued sentence up the line (e.g. read-ahead that the listener has now reached). */
export function promote(key: string, priority: number) {
  const job = jobsByKey.get(key);
  if (job && priority < job.priority) job.priority = priority;
}

/** Drop queued background work (e.g. the person cancelled "save for offline"). */
export function cancelQueued(predicate: (key: string) => boolean) {
  for (let i = queue.length - 1; i >= 0; i--) {
    const job = queue[i];
    if (job.priority === PRIORITY.background && predicate(job.key)) {
      queue.splice(i, 1);
      jobsByKey.delete(job.key);
      job.reject(new DOMException("Cancelled", "AbortError"));
    }
  }
}

/** Is anything the listener is waiting for (or about to hear) queued or being generated? */
export function hasForegroundWork(): boolean {
  if (running && running.priority < PRIORITY.background) return true;
  return queue.some((j) => j.priority < PRIORITY.background);
}

/** For the player's watchdog: is the voice worker alive and doing something? */
export function engineHealth() {
  return {
    status: useKokoroStore.getState().status,
    busy: Boolean(running) || restarting,
    /** ms since the worker last sent anything */
    silentForMs: lastActivityAt ? performance.now() - lastActivityAt : Infinity,
    runningForMs: running ? performance.now() - runningSince : 0,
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
  const stuck = running;
  running = null;
  if (stuck) queue.unshift(stuck);
  restarting = true;
  startWorker(currentDevice, useKokoroStore.getState().status === "ready");
}

/** The "Voice runs on" setting changed: move the model if it's already loaded somewhere else. */
export function applyDevicePreference() {
  if (!worker || !ready) return;
  triedWasm = false;
  void pickDevice().then((device) => {
    if (!worker || device === currentDevice) return;
    logDiag("device-change", undefined, { from: currentDevice, to: device });
    const stuck = running;
    running = null;
    if (stuck) queue.unshift(stuck);
    restarting = true;
    startWorker(device, false);
  });
}
