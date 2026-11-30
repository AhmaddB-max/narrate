"use client";

/**
 * Bridge to the Claude page runtime.
 *
 * When Narrate is published as a Claude-hosted page, `window.claude.use(name)`
 * unlocks platform capabilities: `sample` (ask Claude, for explanations),
 * `tts` (Claude voices), `db` + `assets` + `user` (sync the library between
 * devices) and `desktop` (install as a desktop app). Run locally with
 * `npm run dev`, none of these exist and every caller falls back gracefully.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Runtime = { use(name: string): Promise<unknown> };

const cache = new Map<string, Promise<any>>();

function runtimeNow(): Runtime | null {
  if (typeof window === "undefined") return null;
  const c = (window as any).claude;
  return c && typeof c.use === "function" ? (c as Runtime) : null;
}

/** Wait briefly for the runtime to appear (it may be injected after our first script run). */
function waitForRuntime(ms = 1500): Promise<Runtime | null> {
  const now = runtimeNow();
  if (now || typeof window === "undefined") return Promise.resolve(now);
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      const r = runtimeNow();
      if (r) return resolve(r);
      if (Date.now() - started > ms) return resolve(null);
      setTimeout(tick, 100);
    };
    tick();
  });
}

/** Resolve a capability namespace, or null when this page can't use it. */
export function capability<T = any>(name: string): Promise<T | null> {
  let p = cache.get(name);
  if (!p) {
    p = waitForRuntime().then((rt) => (rt ? rt.use(name).catch(() => null) : null));
    cache.set(name, p);
  }
  return p as Promise<T | null>;
}

export function isHostedOnClaude(): Promise<boolean> {
  return waitForRuntime().then((r) => r !== null);
}

// ── Minimal shapes of the capabilities Narrate uses ─────────────────────────

export interface SampleFn {
  (input: string | Array<{ role: "user" | "assistant"; content: string }>, opts?: {
    onText?: (e: { text: string; delta: string }) => void;
    signal?: AbortSignal;
    modelTier?: "quick" | "default" | "complex";
    cache?: boolean;
  }): Promise<{ text: string; truncated: boolean }>;
}

export interface ClaudeTts {
  speak(text: string, opts?: { voice?: string; rate?: number }): Promise<void>;
  stop(): void;
  setRate(rate: number): void;
  onState(cb: (e: { state: string; reason?: string }) => void): () => void;
}

export interface ClaudeUser {
  id(): Promise<string | null>;
}

export interface ClaudeAssets {
  upload(blob: Blob): Promise<{ id: string; url: string; sizeBytes: number; contentType: string }>;
  delete(id: string): Promise<void>;
}

export interface ClaudeDesktop {
  install?: { state(): Promise<string>; request(): Promise<unknown> };
}
