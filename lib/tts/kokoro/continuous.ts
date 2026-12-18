"use client";

import { logDiag } from "@/lib/diagnostics";
import { isAppleMobile } from "@/lib/platform/webkit";
import { sharedAudio } from "../audio-element";
import type { ContinuousCallbacks, ContinuousHandle, ContinuousHealth, ContinuousSource, SpeakOptions } from "../types";
import { noteBurst, registerEnergyProbe, setListening } from "../energy";
import { bufferTargets, Hysteresis, type BufferTargets } from "../power-policy";
import { estimateWords, nextWordChange, wordAt, wordTimes, type ClipTiming, type WordTime } from "../timing";
import { clipKey, deleteClip, getTiming } from "./clip-cache";
import { currentStrain, PRIORITY, promote, synthesize } from "./engine";
import { parseMp3, silence, type Mp3Clip } from "./mp3";

/**
 * Continuous playback for the on-device narrator.
 *
 * Why: phones stop running a page's code when the screen locks. Playing one
 * short clip per sentence, chained by code, therefore stops at the end of the
 * clip that was playing. Instead, sentences that are ready are joined (with
 * their pauses as real silence) into one "chunk" of audio that plays by
 * itself for a minute or more; the next chunk is started from the audio
 * element's own `ended` event, synchronously, from clips already in memory.
 *
 * Read-ahead is measured in listening time and works in bursts (see
 * ../power-policy.ts): fill up to about four minutes ahead of the playhead,
 * then generate nothing until it drops below a minute and a half, then refill
 * in one go, so the chip rests most of the time. More is kept while the page
 * is hidden, so a locked phone has plenty to play from memory.
 *
 * The word highlight wakes once per word (a timer set for the next word's
 * start), not on every screen refresh, and not at all while the page is
 * hidden.
 */

/** Longest chunk while the page is visible / hidden (seconds of audio). */
const CHUNK_SECS = { visible: 90, hidden: 900 } as const;
/** Sentences being fetched or generated at once for read-ahead. */
const MAX_OUTSTANDING = 3;
/** Rough speaking rate for planning sentences not generated yet. */
const CHARS_PER_SEC = 14;
/** MP3 encoder + decoder delay before a clip's first sample (lamejs, 24 kHz): 1105 samples. */
const MP3_DELAY_S = 1105 / 24000;
/** Format of the narrator's clips (MPEG-2 Layer III, 64 kbps, 24 kHz, mono): used for the placeholder silence. */
const KOKORO_HEADER = new Uint8Array([0xff, 0xf3, 0x84, 0xc4]);

// ── Clips in memory ─────────────────────────────────────────────────────────

/** A clip with its word timings (Kokoro's phoneme durations), when it has them. */
type TimedClip = Mp3Clip & { timing: ClipTiming | null };

/** Decoded-and-measured clips near the playhead, least recently used dropped first. */
class ClipMemory {
  private map = new Map<string, TimedClip>();
  private bytes = 0;
  constructor(private budget: number) {}
  get(key: string): TimedClip | undefined {
    const v = this.map.get(key);
    if (v) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: string, clip: TimedClip) {
    const old = this.map.get(key);
    if (old) {
      this.bytes -= old.frames.byteLength;
      this.map.delete(key);
    }
    this.map.set(key, clip);
    this.bytes += clip.frames.byteLength;
    for (const [k, v] of this.map) {
      if (this.bytes <= this.budget) break;
      this.map.delete(k);
      this.bytes -= v.frames.byteLength;
    }
  }
}

// About 50 minutes of narration at 64 kbps.
const memory = new ClipMemory(24 * 1024 * 1024);
const loading = new Map<string, Promise<TimedClip>>();

async function fetchClip(key: string, text: string, voice: string, priority: number, retry = true): Promise<TimedClip> {
  const blob = await synthesize(key, text, voice, priority);
  const clip = parseMp3(new Uint8Array(await blob.arrayBuffer()));
  if (clip) return { ...clip, timing: await getTiming(key) };
  logDiag("error", "A stored sentence was damaged; making it again", { chars: text.length });
  await deleteClip(key);
  if (!retry) throw new Error("This sentence's audio couldn't be read.");
  return fetchClip(key, text, voice, priority, false);
}

/** Get a sentence's clip into memory (from storage, or generated). */
export function loadClip(key: string, text: string, voice: string, priority: number): Promise<TimedClip> {
  const hit = memory.get(key);
  if (hit) return Promise.resolve(hit);
  const existing = loading.get(key);
  if (existing) {
    promote(key, priority);
    return existing;
  }
  const p = fetchClip(key, text, voice, priority).then((clip) => {
    memory.set(key, clip);
    return clip;
  });
  loading.set(key, p);
  p.finally(() => loading.delete(key)).catch(() => {});
  return p;
}

/** The session that's playing now, if any (background saving checks it before using the voice). */
let active: ContinuousSession | null = null;

/** True when nothing is playing, or the player has its read-ahead in hand. */
function track(session: ContinuousSession) {
  active = session;
}

export function readAheadSatisfied(): boolean {
  return !active || active.readAheadSatisfied();
}

registerEnergyProbe("player", () => (active ? active.bufferInfo() : null));

let bridgeUrl: string | null = null;
/** One second of silence, looped while we wait for a sentence, so the audio session stays alive. */
function bridge(): string {
  if (!bridgeUrl) bridgeUrl = URL.createObjectURL(new Blob([silence(1000, KOKORO_HEADER).bytes as BlobPart], { type: "audio/mpeg" }));
  return bridgeUrl;
}

// ── A playback session ──────────────────────────────────────────────────────

interface Entry {
  index: number;
  /** Seconds into the chunk where the sentence starts / its speech ends / its pause ends. */
  start: number;
  end: number;
  next: number;
  timing: ClipTiming | null;
  /** Each word's time in the clip (filled in when the sentence is first heard). */
  words: WordTime[] | null;
}

interface Chunk {
  entries: Entry[];
  duration: number;
}

type Mode = ContinuousHealth["mode"];

export class ContinuousSession implements ContinuousHandle {
  private readonly audio = sharedAudio();
  private mode: Mode = "starting";
  private chunk: Chunk | null = null;
  private url: string | null = null;
  /** Next sentence not yet placed in a chunk. */
  private cursor: number;
  /** Sentence being heard. */
  private current: number;
  private entryIdx = 0;
  private lastTime = 0;
  /** When the playhead last really moved (0 = not yet in this session). */
  private progressAt = 0;
  /** When the current mode (playing a chunk / waiting) began. */
  private modeSince = performance.now();
  private hasPlayed = false;
  private bridging = false;
  private wordShown = -1;
  /** Timer for the next word (`timeupdate` comes only ~4 times a second, too coarse for words). */
  private wordTimer: ReturnType<typeof setTimeout> | null = null;
  /** Burst-then-rest read-ahead. */
  private readonly hyst = new Hysteresis();
  private ignorePauseUntil = 0;
  private errors = 0;
  private readonly outstanding = new Set<number>();
  private readonly keys = new Map<number, string>();

  constructor(
    private readonly bookId: string,
    private readonly voice: string,
    private readonly src: ContinuousSource,
    start: number,
    private readonly opts: SpeakOptions,
    private readonly cb: ContinuousCallbacks,
  ) {
    this.cursor = this.current = start;
    const a = this.audio;
    a.addEventListener("timeupdate", this.onTime);
    a.addEventListener("ended", this.onEnded);
    a.addEventListener("playing", this.onPlayingEvent);
    a.addEventListener("pause", this.onPause);
    a.addEventListener("error", this.onAudioError);
    document.addEventListener("visibilitychange", this.onVisibility);
    track(this);
    // Must run synchronously: when called from a tap, play() is allowed to start right here.
    this.advance();
    this.fill();
  }

  // ── Public handle ─────────────────────────────────────────────────────────

  stop() {
    if (this.mode === "stopped") return;
    this.mode = "stopped";
    this.stopFollowing();
    setListening(false);
    this.detach();
    this.audio.pause();
    this.audio.loop = false;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.chunk = null;
  }

  private detach() {
    if (active === this) active = null;
    const a = this.audio;
    a.removeEventListener("timeupdate", this.onTime);
    a.removeEventListener("ended", this.onEnded);
    a.removeEventListener("playing", this.onPlayingEvent);
    a.removeEventListener("pause", this.onPause);
    a.removeEventListener("error", this.onAudioError);
    document.removeEventListener("visibilitychange", this.onVisibility);
  }

  setRate(rate: number) {
    this.opts.rate = rate;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    this.fill();
    this.onTime(); // the next word comes sooner or later now
    return true;
  }

  setVolume(volume: number) {
    this.opts.volume = volume;
    this.audio.volume = volume;
    return true;
  }

  health(): ContinuousHealth {
    return { mode: this.mode, segment: this.current, progressAt: this.progressAt, modeSince: this.modeSince };
  }

  sync() {
    this.onTime();
  }

  kick(): string {
    const a = this.audio;
    if (this.mode === "playing") {
      if (a.ended) {
        this.advance();
        return "chunk had ended; started the next";
      }
      if (a.paused) {
        this.play();
        return "re-issued play";
      }
      // Claims to be playing but the playhead is stuck: rebuild from the sentence being heard.
      this.cursor = this.current;
      this.advance();
      return "rebuilt audio from the current sentence";
    }
    if (this.mode === "waiting") {
      if (a.paused) this.play();
      this.outstanding.delete(this.cursor);
      this.request(this.cursor, PRIORITY.now);
      return "asked for the sentence again";
    }
    return "nothing to do";
  }

  // ── Core ──────────────────────────────────────────────────────────────────

  private key(i: number): string {
    let k = this.keys.get(i);
    if (!k) {
      k = clipKey(this.bookId, this.voice, this.src.text(i));
      this.keys.set(i, k);
    }
    return k;
  }

  private hidden() {
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  /** Play whatever is ready from the cursor on, or wait for it. Never awaits. */
  private advance() {
    if (this.mode === "stopped") return;
    if (this.cursor >= this.src.count) {
      this.mode = "ended";
      this.stopFollowing();
      setListening(false);
      this.detach();
      if (this.bridging) this.audio.pause();
      this.cb.onEnd();
      return;
    }
    const chunk = this.compose(this.cursor);
    if (chunk) this.playChunk(chunk.chunk, chunk.parts);
    else this.wait();
  }

  private compose(from: number): { chunk: Chunk; parts: BlobPart[] } | null {
    const max = this.hidden() ? CHUNK_SECS.hidden : CHUNK_SECS.visible;
    const entries: Entry[] = [];
    const parts: BlobPart[] = [];
    let t = 0;
    let sampleRate = 0;
    for (let i = from; i < this.src.count && (entries.length === 0 || t < max); i++) {
      const clip = memory.get(this.key(i));
      if (!clip) break;
      if (sampleRate && clip.sampleRate !== sampleRate) break; // never mix formats in one stream
      sampleRate = clip.sampleRate;
      parts.push(clip.frames as BlobPart);
      const start = t;
      t += clip.seconds;
      const end = t;
      const pause = i < this.src.count - 1 ? this.src.pauseAfterMs(i) : 0;
      if (pause > 0) {
        const s = silence(pause, clip.header);
        parts.push(s.bytes as BlobPart);
        t += s.seconds;
      }
      entries.push({ index: i, start, end, next: t, timing: clip.timing, words: null });
    }
    return entries.length ? { chunk: { entries, duration: t }, parts } : null;
  }

  private playChunk(chunk: Chunk, parts: BlobPart[]) {
    const a = this.audio;
    const old = this.url;
    this.url = URL.createObjectURL(new Blob(parts, { type: "audio/mpeg" }));
    this.chunk = chunk;
    this.entryIdx = 0;
    this.cursor = chunk.entries[chunk.entries.length - 1].index + 1;
    if (this.mode === "waiting" && this.hasPlayed) {
      logDiag("underrun-end", undefined, { waitedMs: Math.round(performance.now() - this.modeSince), at: chunk.entries[0].index });
    }
    this.mode = "playing";
    this.modeSince = performance.now();
    this.bridging = false;
    this.lastTime = 0;
    this.ignorePauseUntil = performance.now() + 400;
    a.loop = false;
    a.src = this.url;
    this.applyOptions();
    this.play();
    if (old) URL.revokeObjectURL(old);
    const first = chunk.entries[0].index;
    if (first !== this.current) {
      this.current = first;
      this.cb.onSegment(first);
    }
    this.wordShown = -1;
    this.onTime();
  }

  /** Wake again when the highlight should next change (only while visible and playing). */
  private scheduleWord(inSecs: number | null) {
    this.stopFollowing();
    if (inSecs === null || this.mode !== "playing" || this.hidden() || this.audio.paused) return;
    const rate = Math.max(0.25, this.audio.playbackRate || this.opts.rate);
    // At most a second apart, so a playhead that jumps or drifts is caught.
    const ms = Math.min(1000, Math.max(15, (inSecs / rate) * 1000));
    this.wordTimer = setTimeout(() => {
      this.wordTimer = null;
      this.onTime();
    }, ms);
  }

  private stopFollowing() {
    if (this.wordTimer) clearTimeout(this.wordTimer);
    this.wordTimer = null;
  }

  /** Word times for a sentence: from Kokoro's durations when the clip has them, else estimated. */
  private wordsFor(e: Entry): WordTime[] {
    if (e.words) return e.words;
    const sentence = this.src.sentence?.(e.index);
    const display = sentence?.display ?? this.src.text(e.index);
    const words =
      sentence?.words ??
      Array.from(display.matchAll(/\S+/g), (m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, spoken: m[0] }));
    const speech = Math.max(0.05, e.end - e.start - MP3_DELAY_S);
    if (e.timing) {
      // Timings are measured from the start of the stored clip (the MP3 delay is already in them).
      e.words = wordTimes(display, words, e.timing, speech).times;
    } else {
      e.words = estimateWords(display, words, speech, 0.06).map((w) => ({ ...w, t0: w.t0 + MP3_DELAY_S, t1: w.t1 + MP3_DELAY_S }));
    }
    return e.words;
  }

  private wait() {
    this.stopFollowing();
    setListening(false);
    if (this.mode !== "waiting") {
      if (this.hasPlayed) logDiag("underrun", "Ran out of prepared narration", { at: this.cursor });
      this.mode = "waiting";
      this.modeSince = performance.now();
      this.current = this.cursor;
      this.cb.onWaiting();
    }
    if (!this.bridging) {
      // Keep the audio element playing (silence) so the system keeps the page's audio alive meanwhile.
      const a = this.audio;
      this.bridging = true;
      this.chunk = null;
      this.ignorePauseUntil = performance.now() + 400;
      a.loop = true;
      a.src = bridge();
      this.applyOptions();
      this.play();
      if (this.url) URL.revokeObjectURL(this.url);
      this.url = null;
    }
    this.request(this.cursor, PRIORITY.now);
  }

  private applyOptions() {
    const a = this.audio as HTMLAudioElement & { webkitPreservesPitch?: boolean };
    a.preservesPitch = true;
    a.webkitPreservesPitch = true;
    a.defaultPlaybackRate = this.opts.rate;
    a.playbackRate = this.opts.rate;
    a.volume = this.opts.volume;
  }

  private play() {
    const p = this.audio.play();
    p?.catch((err: unknown) => {
      if (this.mode === "stopped") return;
      const e = err instanceof Error ? err : new Error(String(err));
      if (e.name === "AbortError") return; // we changed the source; the new play() supersedes it
      logDiag("audio-error", `play() refused: ${e.name}: ${e.message}`, { hidden: this.hidden(), mode: this.mode });
      if (e.name === "NotAllowedError") this.cb.onError(new Error("The browser blocked audio. Press play again."));
    });
  }

  private request(i: number, priority: number) {
    if (i >= this.src.count) return;
    const key = this.key(i);
    if (this.outstanding.has(i)) {
      promote(key, priority);
      return;
    }
    this.outstanding.add(i);
    loadClip(key, this.src.text(i), this.voice, priority).then(
      () => {
        this.outstanding.delete(i);
        if (this.mode === "stopped") return;
        if (this.mode === "waiting" && i === this.cursor) this.advance();
        this.fill();
      },
      (err: unknown) => {
        this.outstanding.delete(i);
        if (this.mode === "stopped" || (err as { name?: string })?.name === "AbortError") return;
        if (this.mode === "waiting" && i === this.cursor) this.cb.onError(err instanceof Error ? err : new Error(String(err)));
      },
    );
  }

  private targets(): BufferTargets {
    return bufferTargets({ hidden: this.hidden(), strain: currentStrain(), suspendsWhenLocked: isAppleMobile() });
  }

  /**
   * Listening time (seconds, at the current speed) that's ready to play from
   * the playhead on: the rest of the chunk plus the sentences in memory after
   * it, up to the first one that isn't. `toEnd` when that reaches the book's end.
   */
  private buffered(limit: number): { secs: number; toEnd: boolean } {
    const rate = Math.max(0.25, this.opts.rate);
    let ahead = this.chunk && this.mode === "playing" ? Math.max(0, this.chunk.duration - this.audio.currentTime) : 0;
    let i = this.cursor;
    for (; i < this.src.count && ahead / rate < limit; i++) {
      const clip = memory.get(this.key(i));
      if (!clip) return { secs: ahead / rate, toEnd: false };
      ahead += clip.seconds + this.src.pauseAfterMs(i) / 1000;
    }
    return { secs: ahead / rate, toEnd: i >= this.src.count };
  }

  bufferInfo() {
    const t = this.targets();
    const b = this.buffered(t.high + 30);
    return { bufferSecs: Math.round(b.secs), toEnd: b.toEnd, refilling: this.hyst.refilling, high: t.high, low: t.low, mode: this.mode };
  }

  /**
   * Keep narration prepared ahead of the playhead, in bursts: once the
   * high-water mark is reached nothing more is generated until what's ready
   * drops below the low-water mark. The sentence about to play never waits.
   */
  private fill() {
    if (this.mode === "stopped" || this.mode === "ended") return;
    const t = this.targets();
    const b = this.buffered(t.high + 1);
    const change = this.hyst.update(b.toEnd ? Infinity : b.secs, t);
    if (change) {
      noteBurst(change, b.secs);
      logDiag(change === "full" ? "readahead-full" : "readahead-refill", undefined, { bufferSecs: Math.round(b.secs), high: t.high, low: t.low, at: this.current });
    }
    if (this.mode === "waiting") this.request(this.cursor, PRIORITY.now);
    if (!this.hyst.refilling) return;
    const target = t.high * Math.max(0.25, this.opts.rate);
    let ahead = this.chunk && this.mode === "playing" ? Math.max(0, this.chunk.duration - this.audio.currentTime) : 0;
    let busy = this.outstanding.size;
    for (let i = this.cursor; i < this.src.count && ahead < target; i++) {
      const clip = memory.get(this.key(i));
      const pause = this.src.pauseAfterMs(i) / 1000;
      if (clip) {
        ahead += clip.seconds + pause;
        continue;
      }
      ahead += this.src.text(i).length / CHARS_PER_SEC + pause;
      if (this.outstanding.has(i)) continue;
      if (busy >= MAX_OUTSTANDING) break;
      busy++;
      // The very next sentence is urgent if little is left to play.
      this.request(i, i === this.cursor && ahead < 20 ? PRIORITY.now : PRIORITY.soon);
    }
  }

  /** Is the read-ahead in hand (resting between bursts), so background saving may use the voice? */
  readAheadSatisfied(): boolean {
    if (this.mode !== "playing" && this.mode !== "waiting") return true;
    if (this.mode === "waiting" || this.outstanding.size > 0) return false;
    return !this.hyst.refilling;
  }

  // ── Audio element events ──────────────────────────────────────────────────

  private onTime = () => {
    if (this.mode !== "playing" || !this.chunk) return;
    const t = this.audio.currentTime;
    const hidden = this.hidden();
    if (Math.abs(t - this.lastTime) > 0.02) {
      this.progressAt = performance.now();
      this.errors = 0;
    }
    this.lastTime = t;
    const entries = this.chunk.entries;
    let k = this.entryIdx;
    if (t < entries[k].start) k = 0;
    while (k < entries.length - 1 && t >= entries[k].next) k++;
    this.entryIdx = k;
    const e = entries[k];
    if (e.index !== this.current) {
      this.current = e.index;
      this.wordShown = -1;
      this.cb.onSegment(e.index);
      this.fill();
    }
    // Hidden or locked: nobody sees the words; only the sentence is followed (from `timeupdate`).
    if (hidden) return this.stopFollowing();
    if (t >= e.end) {
      if (this.wordShown !== -2) {
        this.wordShown = -2;
        this.cb.onWordClear();
      }
      this.scheduleWord(k < entries.length - 1 ? e.next - t : null);
      return;
    }
    const times = this.wordsFor(e);
    const w = wordAt(times, t - e.start);
    const next = nextWordChange(times, t - e.start);
    // Next wake-up: the next word, else the end of this sentence's speech.
    this.scheduleWord((next === null ? e.end - e.start : next) - (t - e.start));
    if (w < 0 || w === this.wordShown) return;
    this.wordShown = w;
    const word = times[w];
    this.cb.onBoundary(e.index, word.start, Math.max(1, word.end - word.start));
  };

  private onEnded = () => {
    if (this.mode !== "playing") return;
    this.progressAt = performance.now();
    // Synchronously, from memory: this is what keeps a locked phone talking.
    this.advance();
    this.fill();
  };

  private onPlayingEvent = () => {
    if (this.mode !== "playing") return;
    setListening(true);
    this.onTime();
    this.hasPlayed = true;
    this.cb.onPlaying();
  };

  private onPause = () => {
    const a = this.audio;
    if (this.mode === "stopped" || this.mode === "ended" || a.ended || !a.paused) return;
    setListening(false);
    this.stopFollowing();
    if (performance.now() < this.ignorePauseUntil) return;
    logDiag("external-pause", undefined, { hidden: this.hidden(), mode: this.mode, at: this.current });
    this.cb.onExternalPause();
  };

  private onAudioError = () => {
    if (this.mode === "stopped") return;
    const err = this.audio.error;
    logDiag("audio-error", err?.message || `media error ${err?.code ?? "?"}`, { mode: this.mode, bridging: this.bridging, at: this.current });
    if (this.bridging) return;
    if (++this.errors <= 2) {
      // Try again from the sentence being heard.
      this.cursor = this.current;
      this.advance();
    } else {
      this.cb.onError(new Error("This part of the narration couldn't be played."));
    }
  };

  private onVisibility = () => {
    this.fill();
    // Back on screen: catch the highlight up at once (and start following words again).
    if (this.mode === "playing") this.onTime();
    else this.stopFollowing();
  };
}
