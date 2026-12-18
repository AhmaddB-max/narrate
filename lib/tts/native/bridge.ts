"use client";

import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { BackgroundSave, SaveHold } from "../power-policy";
import type { ClipTiming } from "../timing";

/**
 * The web side of the native narrator in the iPhone app. The Swift side is
 * native/narrate-audio/ios/Sources/NarrateAudioPlugin (NarrateAudioPlugin.swift
 * lists the same methods). Only used when isNativeApp() is true.
 */

export type NativeState = "idle" | "loading" | "playing" | "paused" | "ended" | "error";
export type NativeModelStatus = "idle" | "downloading" | "warming" | "ready" | "error";

export interface NativeModelInfo {
  status: NativeModelStatus;
  /** 0–1 while downloading. */
  progress: number;
  error?: string;
  /** Seconds of audio produced per second of work (> 1 is faster than real time). */
  speed?: number;
  routing: "automatic" | "processor";
}

export interface NativeSnapshot {
  bookId: string | null;
  state: NativeState;
  index: number;
  voice?: string;
  error?: string;
  model?: NativeModelInfo;
}

export interface NativeStateEvent {
  bookId: string | null;
  state: NativeState;
  index: number;
  error?: string;
}

export interface NativeProgressEvent {
  bookId: string;
  index: number;
  /** Seconds into the sentence being heard (at 1×). Sent at most twice a second, only while the app is on screen. */
  position: number;
  /** Length of that sentence's speech in seconds (0 when unknown). */
  duration: number;
}

export interface NativeOfflineInfo {
  bookId: string;
  done: number;
  total: number;
  running: boolean;
  paused: boolean;
  voice: string;
  /** Why saving is waiting (charger, setting, low power, heat); absent when it isn't. */
  held?: SaveHold | null;
  /** "Prepare whole book now" is under way for this book (full speed, see prepareBook). */
  preparing?: boolean;
  /** While preparing: seconds of work left, from this device's measured speed. */
  etaSeconds?: number;
  /** While preparing: sentences made since it started, and for how long it has run. */
  preparedThisRun?: number;
  elapsedSeconds?: number;
}

export interface NativePlatformInfo {
  /** The iPhone app running on an Apple-silicon Mac ("Designed for iPhone"). */
  onMac: boolean;
  appVersion: string;
  /** The .narratebook format version this build writes (and the newest it reads). */
  packageFormat: number;
}

export interface NativeExportOptions {
  bookId: string;
  voice: string;
  title: string;
  author?: string;
  /** The book exactly as stored in the library (JSON). */
  book: string;
  /** Reading place, bookmarks, pronunciations (JSON, see lib/tts/native/book-package.ts). */
  extras: string;
}

export interface NativeExportResult {
  path: string;
  /** "<Title>.narratebook" */
  name: string;
  bytes: number;
  /** Sentence clips in the file. */
  clips: number;
  voice: string;
  /** When the book was open in this voice: its sentences, and how many are prepared. */
  sentences?: number;
  prepared?: number;
}

export interface NativeImportSummary {
  bookId: string;
  title: string;
  voice: string;
  clips: number;
  bytes: number;
}

/** A book unpacked natively, waiting to be added to the library (JSON texts as in the package). */
export interface NativePendingImport extends NativeImportSummary {
  manifest: string;
  book: string;
  extras: string;
}

export interface NativePackageProgress {
  bookId?: string;
  name?: string;
  done: number;
  total: number;
}

export interface NativeLoadBookOptions {
  bookId: string;
  /** What the narrator reads for each sentence (pronunciation fixes applied). */
  texts: string[];
  /** Extra key per sentence for its stored audio ("" for none): changes when a dictionary fix changes how it sounds. */
  cacheKeys?: string[];
  /** Pause after each sentence in ms at 1× (also marks paragraph ends for the lock-screen buttons). */
  pausesMs: number[];
  chapters: number[];
  chapterTitles: string[];
  title: string;
  author?: string;
  startIndex: number;
  /** When the page last saved its place (epoch ms); the native side keeps its own if newer. */
  startUpdatedAt: number;
  voice: string;
  rate: number;
  volume: number;
}

export interface NarrateAudioPlugin {
  loadBook(options: NativeLoadBookOptions): Promise<NativeSnapshot>;
  unloadBook(): Promise<void>;
  play(options?: { index?: number }): Promise<NativeSnapshot>;
  pause(): Promise<NativeSnapshot>;
  seek(options: { index: number; play?: boolean }): Promise<NativeSnapshot>;
  setRate(options: { rate: number }): Promise<void>;
  setVolume(options: { volume: number }): Promise<void>;
  setVoice(options: { voice: string }): Promise<void>;
  setRouting(options: { mode: "auto" | "cpu" }): Promise<void>;
  prepareModel(): Promise<NativeModelInfo>;
  modelStatus(): Promise<NativeModelInfo>;
  /** `force`: save now even if the background-save setting would wait for the charger. */
  saveBookOffline(options: { bookId: string; force?: boolean }): Promise<NativeOfflineInfo>;
  stopSaving(options: { bookId: string }): Promise<NativeOfflineInfo>;
  offlineProgress(options: { bookId: string }): Promise<NativeOfflineInfo>;
  deleteBook(options: { bookId: string }): Promise<void>;
  speak(options: { text: string; voice: string; rate: number; volume: number }): Promise<{ completed: boolean }>;
  stopSpeaking(): Promise<void>;
  getState(): Promise<NativeSnapshot>;
  /** Install Narrate's pronunciation dictionary (word → Misaki phonemes) in the voice's text frontend. */
  setLexicon(options: { entries: Record<string, string> }): Promise<void>;
  /** The word timings stored with a sentence's audio (Kokoro's phoneme durations); null until it's generated. */
  wordTimings(options: { bookId: string; index: number }): Promise<{ timing: ClipTiming | null }>;
  diagnostics(): Promise<{ text: string }>;
  /** "Save the whole book in the background": only while charging / always / never (kept natively, applies before the page wakes). */
  setPowerPolicy(options: { backgroundSave: BackgroundSave }): Promise<void>;
  /** Where this copy runs (the Mac-only actions need `onMac`). */
  platformInfo(): Promise<NativePlatformInfo>;
  /** "Prepare whole book now": every sentence, full speed, no charger rule (the book must be open). */
  prepareBook(options: { bookId: string }): Promise<NativeOfflineInfo>;
  /** Pause preparing (what's made is kept). */
  stopPreparing(options: { bookId: string }): Promise<NativeOfflineInfo>;
  /** Write `<Title>.narratebook`: the book and every stored sentence clip. Progress: "export" events. */
  exportBook(options: NativeExportOptions): Promise<NativeExportResult>;
  /** Share sheet (AirDrop, Save to Files) or, with mode "save", the save panel, for an exported file. */
  shareExport(options: { path: string; mode?: "share" | "save"; anchor?: { x: number; y: number; width: number; height: number } }): Promise<{
    completed: boolean;
    activity?: string;
  }>;
  /** Pick a .narratebook and unpack it. Then takeImportedBooks() has it. */
  importBook(): Promise<NativeImportSummary | { cancelled: true }>;
  takeImportedBooks(): Promise<{ books: NativePendingImport[] }>;
  /** The book is in the library: drop the native side's pending copy. */
  finishImport(options: { bookId: string }): Promise<void>;
  addListener(event: "state", fn: (e: NativeStateEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: "progress", fn: (e: NativeProgressEvent) => void): Promise<PluginListenerHandle>;
  addListener(event: "model", fn: (e: NativeModelInfo) => void): Promise<PluginListenerHandle>;
  addListener(event: "offline", fn: (e: NativeOfflineInfo) => void): Promise<PluginListenerHandle>;
  addListener(event: "export", fn: (e: NativePackageProgress) => void): Promise<PluginListenerHandle>;
  addListener(event: "import", fn: (e: NativePackageProgress) => void): Promise<PluginListenerHandle>;
  /** A .narratebook was unpacked (from the picker, AirDrop or "Open in Narrate"). Kept until listened to. */
  addListener(event: "imported", fn: (e: NativeImportSummary) => void): Promise<PluginListenerHandle>;
  addListener(event: "importFailed", fn: (e: { name: string; message: string }) => void): Promise<PluginListenerHandle>;
}

export const NarrateAudio = registerPlugin<NarrateAudioPlugin>("NarrateAudio");
