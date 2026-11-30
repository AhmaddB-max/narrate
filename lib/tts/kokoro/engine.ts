"use client";

import { create } from "zustand";
import { getClip, putClip } from "./clip-cache";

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

async function pickDevice(): Promise<"webgpu" | "wasm"> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    if (gpu && (await gpu.requestAdapter())) return "webgpu";
  } catch {
    /* no WebGPU */
  }
  return "wasm";
}

function startWorker(device: "webgpu" | "wasm") {
  worker?.terminate();
  worker = new Worker(new URL("./kokoro.worker.ts", import.meta.url), { type: "module" });
  useKokoroStore.setState({ status: "downloading", progress: 0, device, error: undefined });
  worker.onmessage = (e: MessageEvent) => {
    const m = e.data as
      | { type: "progress"; loaded: number; total: number }
      | { type: "ready"; device: "webgpu" | "wasm" }
      | { type: "init-error"; message: string }
      | { type: "audio"; id: number; mp3: ArrayBuffer; duration: number; ms: number }
      | { type: "synth-error"; id: number; message: string };
    if (m.type === "progress") {
      const progress = m.total ? m.loaded / m.total : 0;
      useKokoroStore.setState({ status: progress >= 0.999 ? "warming" : "downloading", progress });
    } else if (m.type === "ready") {
      useKokoroStore.setState({ status: "ready", progress: 1, device: m.device });
      readyResolve?.();
      pump();
    } else if (m.type === "init-error") {
      if (device === "webgpu" && !triedWasm) {
        // Some GPUs/browsers can't run it; the CPU path always works.
        triedWasm = true;
        startWorker("wasm");
        worker!.postMessage({ type: "init", device: "wasm", dtype: "q8" });
        return;
      }
      useKokoroStore.setState({ status: "error", error: m.message });
      readyReject?.(new Error("The narrator voice couldn't load. Check your connection for the one-time download."));
      ready = null;
    } else if (m.type === "audio" || m.type === "synth-error") {
      const job = running;
      running = null;
      if (job && job.id === m.id) {
        jobsByKey.delete(job.key);
        if (m.type === "audio") {
          const blob = new Blob([m.mp3], { type: "audio/mpeg" });
          const secs = m.duration / Math.max(0.05, m.ms / 1000);
          const prev = useKokoroStore.getState().speed;
          useKokoroStore.setState({ speed: prev ? prev * 0.8 + secs * 0.2 : secs });
          void putClip(job.key, blob);
          job.resolve(blob);
        } else {
          job.reject(new Error(m.message));
        }
      }
      pump();
    }
  };
  worker.onerror = (e) => {
    useKokoroStore.setState({ status: "error", error: e.message || "The narrator voice stopped working." });
    readyReject?.(new Error("The narrator voice stopped working."));
    ready = null;
  };
}

/** Download (first time) and load the model. Safe to call repeatedly. */
export function ensureModel(): Promise<void> {
  if (ready) return ready;
  ready = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  void pickDevice().then((device) => {
    startWorker(device);
    worker!.postMessage({ type: "init", device, dtype: device === "webgpu" ? "fp32" : "q8" });
  });
  ready.catch(() => {});
  return ready;
}

function pump() {
  if (running || !worker || useKokoroStore.getState().status !== "ready") return;
  queue.sort((a, b) => a.priority - b.priority || a.id - b.id);
  const job = queue.shift();
  if (!job) return;
  running = job;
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
