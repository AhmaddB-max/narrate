"use client";

import { logDiag } from "@/lib/diagnostics";
import { isAppleMobile } from "@/lib/platform/webkit";
import { sharedAudio } from "../audio-element";
import { noteBurst, registerEnergyProbe, setListening } from "../energy";
import { clipKeyOf, gapMs, PAUSE_MS, type Passage } from "../passages";
import { bufferTargets, Hysteresis, type BufferTargets } from "../power-policy";
import { tokenTimes, type BookSpeech, type ClipRef } from "../speech-plan";
import { estimateWords, nextWordChange, wordAt, wordTimes, type ClipTiming, type SpeechWord, type WordTime } from "../timing";
import type { ContinuousCallbacks, ContinuousHandle, ContinuousHealth, ContinuousSource, SpeakOptions } from "../types";
import { clipKey, clipsListed, deleteClip, getClip, getTiming, isStored, knownClips } from "./clip-cache";
import { currentStrain, hurry, isBeingMade, makePassage, passageKey, PRIORITY, release } from "./engine";
import { MP3_DELAY_SAMPLES, parseMp3, silence, type Mp3Clip } from "./mp3";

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
 * Audio is made a passage at a time (a few sentences spoken in one go, see
 * ../passages.ts), and each passage gives one clip per sentence. Starting at a
 * sentence whose passage isn't there yet would mean waiting for up to 15
 * seconds of audio to be made, so a short "starter" passage is made first,
 * then the rest of that passage, and from the next passage on the book's
 * regular plan applies. Starters are kept in memory only: they depend on where
 * you happened to start, the regular plan doesn't.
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
/** Passages asked of the voice at once for read-ahead (one being made, one waiting), and stored clips being read. */
const MAX_MAKING = 2;
const MAX_READING = 8;
/** With less than this ready (seconds), the next passage is urgent. */
const URGENT_SECS = 20;
/** Near-silence at a clip's edges when it isn't known (seconds). */
const EDGE_S = { lead: 0.04, tail: 0.3 } as const;
/** The last word stays lit this long after its sound ends (seconds). */
const WORD_LINGER_S = 0.12;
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

/** Silence the MP3 format adds between this clip's sound and the next clip's: its delay plus its padding (seconds). */
function overhead(clip: TimedClip): number {
  const length = clip.timing?.length;
  return length ? Math.max(0, clip.seconds - length / clip.sampleRate) : MP3_DELAY_SAMPLES / clip.sampleRate;
}

/** A clip's quiet edges, as `gapMs` wants them. */
function edges(clip: TimedClip): { lead: number; tail: number; timing: ClipTiming } {
  const sr = clip.sampleRate;
  return { lead: clip.timing?.lead ?? EDGE_S.lead * sr, tail: clip.timing?.tail ?? EDGE_S.tail * sr, timing: clip.timing ?? { v: 1, sr, parts: [] } };
}

/** Silence to put between two clips so the pause heard is at least `pauseMs`; 0 when what's there is enough. */
function gapBetween(pauseMs: number, before: TimedClip, after: TimedClip | null): number {
  const ms = gapMs(pauseMs, edges(before), after && edges(after), overhead(before) * 1000);
  return ms >= 12 ? ms : 0; // silence comes in steps of 24 ms
}

/** Where a sentence's audio is kept: which book (for storage) and voice, and whether it's stored at all. */
interface Shelf {
  bookId: string;
  voice: string;
  store: boolean;
}

/** Read a stored clip into memory; false if it isn't there or is damaged (then it's forgotten, to be made again). */
async function readClip(key: string): Promise<boolean> {
  const blob = await getClip(key);
  const clip = blob && parseMp3(new Uint8Array(await blob.arrayBuffer()));
  if (clip) {
    memory.set(key, { ...clip, timing: await getTiming(key) });
    return true;
  }
  if (blob) logDiag("error", "A stored sentence was damaged; making it again");
  await deleteClip(key);
  return false;
}

/** Have a passage spoken and put its clips into memory. */
async function makeClips(shelf: Shelf, passage: Passage, priority: number, owner: string): Promise<void> {
  const made = await makePassage({ bookId: shelf.bookId, voice: shelf.voice, passage, store: shelf.store && !passage.starter, priority, owner });
  for (const m of made) {
    const clip = parseMp3(new Uint8Array(await m.blob.arrayBuffer()));
    if (!clip) throw new Error("This sentence's audio couldn't be read.");
    memory.set(m.key, { ...clip, timing: m.timing });
  }
}

/** Starter clips made for each book, by sentence and part, so skipping about after a jump finds them again. */
const startersOf = new WeakMap<BookSpeech, Map<number, Map<number, ClipRef>>>();
let sessions = 0;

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
  /** Seconds into the chunk where the sentence starts / its speech ends / the next one starts. */
  start: number;
  end: number;
  next: number;
  /** Null when a part has none. */
  timing: ClipTiming | null;
  /** Each word's time from `start` (filled in when the sentence is first heard). */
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
  private readonly owner = `player:${++sessions}`;
  /** Work asked for and not back yet, by clip (stored) or passage (to be made). */
  private readonly outstanding = new Map<string, "reading" | "making">();
  /** Sections whose text is being prepared, by their first sentence. */
  private readonly preparing = new Set<number>();
  /** How this session starts has been decided (a starter passage, or the regular plan at once). */
  private chosen = false;
  /** Starter passages this session needs, by their key. */
  private readonly starters = new Set<string>();
  private readonly book: BookSpeech;

  constructor(
    private readonly shelf: Shelf,
    private readonly src: ContinuousSource,
    start: number,
    private readonly opts: SpeakOptions,
    private readonly cb: ContinuousCallbacks,
  ) {
    this.book = src.book;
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
    release(this.owner);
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
    const waitingFor = this.mode === "waiting" ? (this.partsOf(this.cursor) ?? []).filter((r) => !this.clip(r)) : [];
    const pendingSeconds = waitingFor.reduce((t, r) => t + r.passage.seconds, 0);
    return { mode: this.mode, segment: this.current, progressAt: this.progressAt, modeSince: this.modeSince, pendingSeconds };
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
      this.outstanding.clear();
      this.preparing.clear();
      this.request(this.cursor, PRIORITY.now);
      return "asked for the sentence again";
    }
    return "nothing to do";
  }

  // ── Core ──────────────────────────────────────────────────────────────────

  /** The clip in memory, if it's there. */
  private clip(r: ClipRef): TimedClip | undefined {
    return memory.get(this.key(r));
  }

  private key(r: ClipRef): string {
    return clipKey(this.shelf.bookId, this.shelf.voice, r.key);
  }

  private beingMade(passage: Passage): boolean {
    return isBeingMade(passageKey(this.shelf.bookId, this.shelf.voice, passage));
  }

  /** The starter clip that could stand in for a part of sentence `i`, if one was ever planned. */
  private starterFor(i: number, r: ClipRef): ClipRef | undefined {
    return startersOf.get(this.book)?.get(i)?.get(r.passage.sentences[r.n].part);
  }

  /**
   * Where sentence `i`'s audio comes from, part by part: whatever is in memory, else what is
   * stored, else this session's starter, else the regular passage. [] when there is nothing
   * to say; null when its text isn't prepared yet.
   */
  private partsOf(i: number): ClipRef[] | null {
    const refs = this.book.clips(i);
    if (!refs || !startersOf.get(this.book)?.has(i)) return refs;
    return refs.map((r) => {
      const s = this.starterFor(i, r);
      if (!s || this.clip(r)) return r;
      if (this.clip(s)) return s;
      return this.starters.has(s.passage.key) && !isStored(this.key(r)) && !this.beingMade(r.passage) ? s : r;
    });
  }

  /** Everything needed to play sentence `i` is in memory. */
  private ready(i: number): boolean {
    return this.partsOf(i)?.every((r) => this.clip(r)) ?? false;
  }

  /** Decide how to start: with the regular passage if its audio is there, else with a short starter. False: not known yet. */
  private choose(): boolean {
    if (this.chosen) return true;
    let i = this.cursor;
    while (i < this.src.count && this.book.clips(i)?.length === 0) i++;
    if (i < this.src.count) {
      if (!this.book.ready(i) || !clipsListed()) {
        this.prepare(i);
        return false;
      }
      const refs = this.book.clips(i)!;
      const coming = refs.every((r) => {
        const s = this.starterFor(i, r);
        return this.clip(r) || isStored(this.key(r)) || this.beingMade(r.passage) || (s && (this.clip(s) || this.beingMade(s.passage)));
      });
      if (coming) {
        // Skipping about near a jump: the starters made (or being made) for it serve to the end of the passage.
        for (const s of refs[refs.length - 1].passage.sentences) {
          const starter = s.index >= i && startersOf.get(this.book)?.get(s.index)?.get(s.part);
          if (starter) this.starters.add(starter.passage.key);
        }
      } else this.planStarters(i);
    }
    this.chosen = true;
    return true;
  }

  /** Short passages to begin with at sentence `i`; from the next regular passage on, the book's plan applies. */
  private planStarters(i: number) {
    let all = startersOf.get(this.book);
    if (!all) startersOf.set(this.book, (all = new Map()));
    for (const passage of this.book.starters(i) ?? []) {
      if (!passage.starter) continue; // the regular passage is short enough to begin with
      this.starters.add(passage.key);
      passage.sentences.forEach((s, n) => {
        const parts = all.get(s.index) ?? new Map<number, ClipRef>();
        all.set(s.index, parts.set(s.part, { passage, n, key: clipKeyOf(passage, n) }));
      });
    }
  }

  /** Turn the section sentence `i` is in into phonemes and passages (and read the list of stored clips), then carry on. */
  private prepare(i: number) {
    const [from] = this.book.range(i);
    if (this.preparing.has(from)) return;
    this.preparing.add(from);
    Promise.all([this.book.ensure(i), knownClips()]).then(
      () => {
        this.preparing.delete(from);
        this.carryOn();
      },
      (err: unknown) => {
        this.preparing.delete(from);
        logDiag("error", `Preparing the text failed: ${err instanceof Error ? err.message : String(err)}`, { at: i });
        if (this.mode === "waiting" && this.book.range(this.cursor)[0] === from) this.cb.onError(new Error("The narrator's dictionary couldn't be loaded. Check your connection and press play again."));
      },
    );
  }

  /** Something arrived: play it if it's what we were waiting for, and ask for more. */
  private carryOn() {
    if (this.mode === "stopped" || this.mode === "ended") return;
    if (this.mode === "waiting") this.advance();
    this.fill();
  }

  private hidden() {
    return typeof document !== "undefined" && document.visibilityState === "hidden";
  }

  /** Play whatever is ready from the cursor on, or wait for it. Never awaits. */
  private advance() {
    if (this.mode === "stopped") return;
    // Nothing to say (a row of asterisks): step over it.
    while (this.cursor < this.src.count && this.book.clips(this.cursor)?.length === 0) this.cursor++;
    if (this.cursor >= this.src.count) {
      this.mode = "ended";
      this.stopFollowing();
      setListening(false);
      this.detach();
      if (this.bridging) this.audio.pause();
      this.cb.onEnd();
      return;
    }
    const chunk = this.choose() ? this.compose(this.cursor) : null;
    if (chunk) this.playChunk(chunk.chunk, chunk.parts, chunk.next);
    else this.wait();
  }

  private compose(from: number): { chunk: Chunk; parts: BlobPart[]; next: number } | null {
    const max = this.hidden() ? CHUNK_SECS.hidden : CHUNK_SECS.visible;
    const entries: Entry[] = [];
    const parts: BlobPart[] = [];
    let t = 0;
    /** The clip before, and the pause planned after it. */
    let before: { clip: TimedClip; pauseMs: number } | null = null;
    const place = (after: TimedClip | null) => {
      const gap = before ? gapBetween(before.pauseMs, before.clip, after) : 0;
      if (!before || !gap) return;
      const s = silence(gap, before.clip.header);
      parts.push(s.bytes as BlobPart);
      t += s.seconds;
    };
    let i = from;
    for (; i < this.src.count && (entries.length === 0 || t < max); i++) {
      const refs = this.partsOf(i);
      if (!refs) break;
      if (!refs.length) continue;
      const clips = refs.map((r) => this.clip(r));
      if (!clips.every((c): c is TimedClip => Boolean(c))) break;
      if (before && clips.some((c) => c.sampleRate !== before!.clip.sampleRate)) break; // never mix formats in one stream
      let start = t;
      let end = t;
      const timing: ClipTiming = { v: 1, sr: clips[0].sampleRate, parts: [] };
      let timed = true;
      clips.forEach((clip, k) => {
        place(clip);
        if (k === 0) {
          start = t;
          if (entries.length) entries[entries.length - 1].next = t;
        }
        parts.push(clip.frames as BlobPart);
        if (clip.timing?.parts.length) for (const p of clip.timing.parts) timing.parts.push({ ...p, at: p.at + Math.round((t - start) * timing.sr) });
        else timed = false;
        const e = edges(clip);
        end = Math.min(t + clip.seconds, clip.timing?.length ? t + (MP3_DELAY_SAMPLES + clip.timing.length - e.tail) / clip.sampleRate + WORD_LINGER_S : Infinity);
        t += clip.seconds;
        before = { clip, pauseMs: k < clips.length - 1 ? PAUSE_MS.part : this.book.pauseAfter(i) };
      });
      entries.push({ index: i, start, end, next: t, timing: timed ? timing : null, words: null });
    }
    if (!entries.length) return null;
    // Silent sentences at the end belong to this chunk; then the pause before whatever comes next.
    if (i < this.src.count) place(null);
    entries[entries.length - 1].next = t;
    return { chunk: { entries, duration: t }, parts, next: i };
  }

  private playChunk(chunk: Chunk, parts: BlobPart[], next: number) {
    const a = this.audio;
    const old = this.url;
    this.url = URL.createObjectURL(new Blob(parts, { type: "audio/mpeg" }));
    this.chunk = chunk;
    this.entryIdx = 0;
    this.cursor = next;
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

  /** Word times for a sentence: counted off from the voice's own durations, else lined up by likeness, else estimated. */
  private wordsFor(e: Entry): WordTime[] {
    if (e.words) return e.words;
    const unit = this.book.unit(e.index);
    const exact = unit && e.timing ? tokenTimes(unit.tokens, unit.phonemes, e.timing) : null;
    if (exact) {
      e.words = exact.map((w) => ({ start: w.start, end: w.end, t0: w.from, t1: w.to }));
    } else {
      const display = this.src.text(e.index);
      const words: SpeechWord[] = unit
        ? unit.tokens.filter((x) => x.isWord && x.phonemes).map((x) => ({ start: x.start, end: x.end, spoken: x.spoken }))
        : Array.from(display.matchAll(/\S+/g), (m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, spoken: m[0] }));
      const delay = MP3_DELAY_SAMPLES / 24000;
      const speech = Math.max(0.05, e.end - e.start - delay);
      e.words = e.timing
        ? wordTimes(display, words, e.timing, speech).times // measured from the start of the stored clip (the MP3 delay is already in them)
        : estimateWords(display, words, speech, 0.06).map((w) => ({ ...w, t0: w.t0 + delay, t1: w.t1 + delay }));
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
      // The listener is at this sentence now, so the page must move there too: it ignores the
      // words of any sentence but its own, and playChunk only announces a sentence that's new.
      const moved = this.current !== this.cursor;
      this.current = this.cursor;
      this.wordShown = -1;
      if (moved) this.cb.onSegment(this.cursor);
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

  /** Get sentence `i`'s audio into memory: read it from storage, or have its passage made. */
  private request(i: number, priority: number) {
    if (i >= this.src.count) return;
    if (!this.chosen && !this.choose()) return;
    const refs = this.partsOf(i);
    if (!refs) return this.prepare(i);
    for (const r of refs) {
      if (this.clip(r)) continue;
      const clip = this.key(r);
      const work = passageKey(this.shelf.bookId, this.shelf.voice, r.passage);
      const stored = !r.passage.starter && isStored(clip);
      const id = stored ? clip : work;
      const busy = this.outstanding.has(id);
      if (busy) {
        if (!stored) hurry(work, this.owner, priority);
        continue;
      }
      this.outstanding.set(id, stored ? "reading" : "making");
      (stored ? readClip(clip) : makeClips(this.shelf, r.passage, priority, this.owner)).then(
        () => {
          this.outstanding.delete(id);
          this.carryOn();
        },
        (err: unknown) => {
          this.outstanding.delete(id);
          if (this.mode === "stopped" || (err as { name?: string })?.name === "AbortError") return;
          const needed = this.mode === "waiting" && (this.partsOf(this.cursor) ?? []).some((x) => x.passage.key === r.passage.key && !this.clip(x));
          if (needed) this.cb.onError(err instanceof Error ? err : new Error(String(err)));
        },
      );
    }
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
      const secs = this.secondsOf(i);
      if (secs === null) return { secs: ahead / rate, toEnd: false };
      ahead += secs;
    }
    return { secs: ahead / rate, toEnd: i >= this.src.count };
  }

  /** Seconds sentence `i` takes with the pause after it, if it's in memory (null if not). */
  private secondsOf(i: number): number | null {
    const refs = this.partsOf(i);
    if (!refs) return null;
    let secs = 0;
    let last: TimedClip | null = null;
    for (const r of refs) {
      const clip = this.clip(r);
      if (!clip) return null;
      secs += clip.seconds;
      last = clip;
    }
    return last ? secs + gapBetween(this.book.pauseAfter(i), last, null) / 1000 : 0;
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
    const busy = { reading: 0, making: 0 };
    for (const kind of this.outstanding.values()) busy[kind]++;
    if (!this.choose()) return; // carries on when it's known how to start
    for (let i = this.cursor; i < this.src.count && ahead < target; i++) {
      const secs = this.secondsOf(i);
      if (secs !== null) {
        ahead += secs;
        continue;
      }
      const refs = this.partsOf(i);
      if (!refs) {
        this.prepare(i);
        break;
      }
      const asked = this.outstanding.size;
      const makes = refs.some((r) => !this.clip(r) && (r.passage.starter || !isStored(this.key(r))) && !this.outstanding.has(passageKey(this.shelf.bookId, this.shelf.voice, r.passage)));
      if (makes ? busy.making >= MAX_MAKING : busy.reading >= MAX_READING) break;
      // What plays next is urgent while little is left to play.
      this.request(i, ahead < URGENT_SECS ? PRIORITY.now : PRIORITY.soon);
      busy[makes ? "making" : "reading"] += this.outstanding.size - asked;
      for (const r of refs) ahead += (r.passage.seconds * (r.passage.sentences[r.n].tokenEnd - r.passage.sentences[r.n].tokenStart)) / Math.max(1, r.passage.tokens);
      ahead += this.book.pauseAfter(i) / 1000;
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
