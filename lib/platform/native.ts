"use client";

import { Capacitor } from "@capacitor/core";

/**
 * Is this page running inside Narrate's own iPhone app (the Capacitor shell in
 * ios/) rather than in a browser? There the voice and playback are native
 * (native/narrate-audio); everywhere else nothing changes.
 */
export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "ios";
  } catch {
    return false;
  }
}
