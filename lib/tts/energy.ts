"use client";

import { registerDiagnosticsContext } from "@/lib/diagnostics";

/**
 * Energy counters for the browser narrator, shown in "Copy diagnostics" and
 * read by the e2e test. The number that matters most is seconds of
 * generation per minute of listening: with read-ahead only (no whole-book
 * saving) it should sit near the device's cost of making one minute of audio
 * at the current speed, and it shouldn't creep up while you listen.
 *
 * Totals are kept in localStorage ("narrate-energy") so they survive reloads
 * and cover real use; `since` says when counting started.
 */

interface Counters {
  /** When counting started (epoch ms). */
  since: number;
  /** Work spent generating (ms), split by what it was for. */
  aheadMs: number;
  backgroundMs: number;
  aheadSentences: number;
  backgroundSentences: number;
  /** Seconds of audio produced. */
  audioSecs: number;
  /** Times the voice model was loaded again after the first load, by reason. */
  reloads: Record<string, number>;
  /** Time spent actually listening (audio playing), ms. */
  listeningMs: number;
  listeningSince: number;
  /** Read-ahead bursts started / ended. */
  refills: number;
  fulls: number;
  /** When the last burst started and ended (performance.now()), and the buffer then. */
  lastRefill: { at: number; bufferSecs: number } | null;
  lastFull: { at: number; bufferSecs: number } | null;
}

const KEY = "narrate-energy";
const c: Counters = {
  since: Date.now(),
  aheadMs: 0,
  backgroundMs: 0,
  aheadSentences: 0,
  backgroundSentences: 0,
  audioSecs: 0,
  reloads: {},
  listeningMs: 0,
  listeningSince: 0,
  refills: 0,
  fulls: 0,
  lastRefill: null,
  lastFull: null,
};

// Totals from earlier visits.
try {
  const raw = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
  if (raw) {
    const saved = JSON.parse(raw) as Partial<Counters>;
    for (const k of ["since", "aheadMs", "backgroundMs", "aheadSentences", "backgroundSentences", "audioSecs", "listeningMs", "refills", "fulls"] as const) {
      if (typeof saved[k] === "number" && Number.isFinite(saved[k])) c[k] = saved[k];
    }
    if (saved.reloads && typeof saved.reloads === "object") c.reloads = { ...saved.reloads };
  }
} catch {
  /* unreadable: start counting afresh */
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persist() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const listeningMs = c.listeningMs + (c.listeningSince ? performance.now() - c.listeningSince : 0);
    const { lastRefill, lastFull, listeningSince, ...rest } = c;
    void lastRefill;
    void lastFull;
    void listeningSince;
    localStorage.setItem(KEY, JSON.stringify({ ...rest, listeningMs }));
  } catch {
    /* storage full or blocked: the in-memory counters still work */
  }
}
function persistSoon() {
  saveTimer ??= setTimeout(persist, 5000);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", persist);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && persist());
}

/** Start counting afresh (e.g. to measure one listening session). */
export function resetEnergyCounters() {
  Object.assign(c, { since: Date.now(), aheadMs: 0, backgroundMs: 0, aheadSentences: 0, backgroundSentences: 0, audioSecs: 0, reloads: {}, listeningMs: 0, refills: 0, fulls: 0, lastRefill: null, lastFull: null });
  c.listeningSince = c.listeningSince ? performance.now() : 0;
  persist();
}

type Probe = () => Record<string, unknown> | null;
const probes = new Map<string, Probe>();

/** Another module reports its live state here (the player's buffer, the engine's strain, battery). */
export function registerEnergyProbe(name: string, probe: Probe) {
  probes.set(name, probe);
}

export function noteGeneration(ms: number, audioSecs: number, background: boolean) {
  if (background) {
    c.backgroundMs += ms;
    c.backgroundSentences++;
  } else {
    c.aheadMs += ms;
    c.aheadSentences++;
  }
  c.audioSecs += audioSecs;
  persistSoon();
}

export function noteReload(reason: string) {
  c.reloads[reason] = (c.reloads[reason] ?? 0) + 1;
  persistSoon();
}

/** Audio is (not) audibly playing. */
export function setListening(on: boolean) {
  const now = performance.now();
  if (on && !c.listeningSince) c.listeningSince = now;
  else if (!on && c.listeningSince) {
    c.listeningMs += now - c.listeningSince;
    c.listeningSince = 0;
    persistSoon();
  }
}

export function noteBurst(kind: "full" | "refill", bufferSecs: number) {
  const mark = { at: performance.now(), bufferSecs: Math.round(bufferSecs * 10) / 10 };
  if (kind === "full") {
    c.fulls++;
    c.lastFull = mark;
  } else {
    c.refills++;
    c.lastRefill = mark;
  }
  persistSoon();
}

const round = (x: number, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

export function energySnapshot() {
  const listeningMs = c.listeningMs + (c.listeningSince ? performance.now() - c.listeningSince : 0);
  const minutes = listeningMs / 60_000;
  const genSecs = (c.aheadMs + c.backgroundMs) / 1000;
  const live: Record<string, unknown> = {};
  for (const [name, probe] of probes) {
    try {
      const v = probe();
      if (v) Object.assign(live, name === "player" ? v : { [name]: v });
    } catch {
      /* a broken probe shouldn't break the report */
    }
  }
  return {
    since: new Date(c.since).toISOString().slice(0, 16).replace("T", " "),
    listeningMin: round(minutes, 2),
    generationSecs: round(genSecs),
    readAheadSecs: round(c.aheadMs / 1000),
    backgroundSecs: round(c.backgroundMs / 1000),
    /** Seconds of generation per minute of listening (all work / only what listening needed). */
    genSecsPerListeningMin: minutes > 0.05 ? round(genSecs / minutes, 2) : null,
    readAheadSecsPerListeningMin: minutes > 0.05 ? round(c.aheadMs / 1000 / minutes, 2) : null,
    sentences: { readAhead: c.aheadSentences, background: c.backgroundSentences },
    audioMadeMin: round(c.audioSecs / 60, 2),
    reloads: Object.values(c.reloads).reduce((a, b) => a + b, 0),
    reloadReasons: { ...c.reloads },
    bursts: { refills: c.refills, fulls: c.fulls, lastRefill: c.lastRefill, lastFull: c.lastFull },
    ...live,
  };
}

registerDiagnosticsContext("Energy", energySnapshot);
