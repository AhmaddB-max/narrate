"use client";

/**
 * A small flight recorder for narration problems.
 *
 * Keeps the last ~200 notable events (stalls, recoveries, worker restarts,
 * errors) plus the timing of the last 60 generated sentences, in memory and in
 * localStorage ("narrate-diagnostics"), so it survives a crash or reload.
 * Settings → Voice → "Copy diagnostics" turns it into plain text the owner
 * can paste into a message. Nothing here leaves the device on its own.
 */

export interface DiagEvent {
  /** Epoch milliseconds. */
  t: number;
  /** Short kind, e.g. "stall", "recover", "worker-restart", "error". */
  k: string;
  m?: string;
  d?: Record<string, unknown>;
}

/** [time, ms of work, ms of audio, characters, device] */
type SynthSample = [number, number, number, number, string];

interface Stored {
  v: 1;
  events: DiagEvent[];
  synth: SynthSample[];
}

const KEY = "narrate-diagnostics";
const MAX_EVENTS = 200;
const MAX_SYNTH = 60;
/** Kinds worth writing to storage straight away (a crash may follow). */
const URGENT = new Set(["stall", "recover", "worker-restart", "worker-crash", "error", "audio-error", "fallback-voice", "resume-visible"]);

let state: Stored | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let installed = false;
const contexts = new Map<string, () => unknown>();

function load(): Stored {
  if (state) return state;
  state = { v: 1, events: [], synth: [] };
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Stored>;
      if (Array.isArray(parsed.events)) state.events = parsed.events.slice(-MAX_EVENTS);
      if (Array.isArray(parsed.synth)) state.synth = parsed.synth.slice(-MAX_SYNTH);
    }
  } catch {
    /* unreadable or blocked storage: start fresh */
  }
  return state;
}

function flush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (!state) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or blocked: the in-memory copy still works */
  }
}

function scheduleFlush(urgent: boolean) {
  if (urgent) return flush();
  flushTimer ??= setTimeout(flush, 2000);
}

/** Record one event. Cheap; safe to call from anywhere on the main thread. */
export function logDiag(kind: string, message?: string, data?: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  installGlobalHandlers();
  const s = load();
  const ev: DiagEvent = { t: Date.now(), k: kind };
  if (message) ev.m = message.slice(0, 300);
  if (data) ev.d = data;
  s.events.push(ev);
  if (s.events.length > MAX_EVENTS) s.events.splice(0, s.events.length - MAX_EVENTS);
  scheduleFlush(URGENT.has(kind));
}

/** Record how long one sentence took to generate. */
export function logSynth(ms: number, audioSeconds: number, chars: number, device: string) {
  if (typeof window === "undefined") return;
  const s = load();
  s.synth.push([Date.now(), Math.round(ms), Math.round(audioSeconds * 1000), chars, device]);
  if (s.synth.length > MAX_SYNTH) s.synth.splice(0, s.synth.length - MAX_SYNTH);
  scheduleFlush(false);
}

/** Let a module add its current state to the report (called only when the report is built). */
export function registerDiagnosticsContext(name: string, read: () => unknown) {
  contexts.set(name, read);
}

const sections: Array<() => Promise<string>> = [];

/** Add a whole block of text to the end of the report (e.g. the iPhone app's native log). */
export function registerDiagnosticsSection(read: () => Promise<string>) {
  sections.push(read);
}

export function clearDiagnostics() {
  state = { v: 1, events: [], synth: [] };
  flush();
}

/** Write pending events now (page is being hidden or closed). */
export function flushDiagnostics() {
  if (state) flush();
}

function installGlobalHandlers() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (e) => logDiag("error", e.message || "Script error", { src: e.filename ? `${e.filename}:${e.lineno}` : undefined }));
  window.addEventListener("unhandledrejection", (e) => {
    const r = e.reason as { name?: string; message?: string } | undefined;
    if (r?.name === "AbortError") return; // cancelled work, not a fault
    logDiag("error", `Unhandled: ${r?.message ?? String(e.reason)}`);
  });
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const a = [...xs].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
}

function iso(t: number) {
  try {
    return new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
  } catch {
    return String(t);
  }
}

/** Everything in one plain-text block, ready to paste. */
export async function diagnosticsReport(): Promise<string> {
  const s = load();
  const nav = navigator as Navigator & { deviceMemory?: number; gpu?: unknown; standalone?: boolean };
  const lines: string[] = [];
  lines.push("Narrate diagnostics", `Generated: ${iso(Date.now())}`, "");
  lines.push("Device");
  lines.push(`  User agent: ${nav.userAgent}`);
  lines.push(`  Platform: ${nav.platform || "?"}, touch points: ${nav.maxTouchPoints ?? 0}, cores: ${nav.hardwareConcurrency ?? "?"}, memory: ${nav.deviceMemory ?? "?"} GB`);
  lines.push(`  Screen: ${screen.width}x${screen.height} @${window.devicePixelRatio}x, installed app: ${matchMedia("(display-mode: standalone)").matches || nav.standalone === true}`);
  lines.push(`  WebGPU exposed: ${Boolean(nav.gpu)}, cross-origin isolated: ${Boolean(window.crossOriginIsolated)}`);
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    if (est) lines.push(`  Storage: ${Math.round((est.usage ?? 0) / 1e6)} MB used of ${Math.round((est.quota ?? 0) / 1e6)} MB, persistent: ${persisted ?? "?"}`);
  } catch {
    /* not available */
  }
  for (const [name, read] of contexts) {
    try {
      lines.push(`  ${name}: ${JSON.stringify(read())}`);
    } catch {
      /* ignore a broken context */
    }
  }
  lines.push("");
  if (s.synth.length) {
    const ms = s.synth.map((x) => x[1]);
    const rtf = s.synth.map((x) => x[2] / Math.max(1, x[1]));
    lines.push(
      `Generation (last ${s.synth.length} sentences): median ${median(ms)} ms, slowest ${Math.max(...ms)} ms, median speed ${median(rtf).toFixed(2)}x real time`,
    );
    lines.push("  " + s.synth.slice(-20).map((x) => `${x[1]}ms/${(x[2] / 1000).toFixed(1)}s/${x[3]}c/${x[4]}`).join(" "));
    lines.push("");
  }
  lines.push(`Events (last ${s.events.length}, oldest first)`);
  for (const e of s.events) {
    lines.push(`  ${iso(e.t)}  ${e.k}${e.m ? `  ${e.m}` : ""}${e.d ? `  ${JSON.stringify(e.d)}` : ""}`);
  }
  for (const read of sections) {
    try {
      const text = await Promise.race([read(), new Promise<string>((_, reject) => setTimeout(() => reject(new Error("timed out")), 3000))]);
      lines.push("", text);
    } catch (e) {
      lines.push("", `(A section couldn't be read: ${e instanceof Error ? e.message : String(e)})`);
    }
  }
  return lines.join("\n");
}
