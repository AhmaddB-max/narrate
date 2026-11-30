"use client";

/**
 * One shared <audio> element for recorded-clip providers (on-device narrator,
 * cloud voices). iPhones only let a page play audio it started from a tap;
 * "unlocking" the element inside the tap keeps it allowed for later sentences
 * that arrive asynchronously.
 */
let audio: HTMLAudioElement | null = null;
let unlocked = false;

// 0.05 s of silence, as a tiny WAV
const SILENCE =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

export function sharedAudio(): HTMLAudioElement {
  if (!audio) {
    audio = new Audio();
    audio.preload = "auto";
    audio.setAttribute("playsinline", "");
  }
  return audio;
}

/** Call synchronously inside a click/tap handler. */
export function unlockAudio() {
  if (unlocked || typeof window === "undefined") return;
  const a = sharedAudio();
  try {
    a.src = SILENCE;
    const p = a.play();
    unlocked = true;
    void p?.then(() => a.pause()).catch(() => (unlocked = false));
  } catch {
    unlocked = false;
  }
}
