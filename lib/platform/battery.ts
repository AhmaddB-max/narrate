"use client";

import { create } from "zustand";
import { logDiag } from "@/lib/diagnostics";

/**
 * Is this device charging? Used to save whole books in the background only
 * while it's plugged in (Settings → Voice).
 *
 * Chromium browsers (Chrome, Edge, Arc… on the Mac) answer through
 * `navigator.getBattery()`. Safari and Firefox don't expose it; there the
 * answer is unknown and counts as not charging. In the iPhone app the native
 * side reads the battery itself (NarrationEngine.swift).
 */

interface BatteryManagerLike extends EventTarget {
  charging: boolean;
  level: number;
}

export const usePowerStore = create<{ charging: boolean | null; level: number | null; supported: boolean | null }>(() => ({
  charging: null,
  level: null,
  supported: null,
}));

let started = false;

export function watchBattery() {
  if (started || typeof navigator === "undefined") return;
  started = true;
  const get = (navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> }).getBattery;
  if (typeof get !== "function") {
    usePowerStore.setState({ supported: false, charging: null });
    logDiag("power", "This browser doesn't say whether the device is charging; treated as not charging");
    return;
  }
  get
    .call(navigator)
    .then((b) => {
      const update = (log: boolean) => {
        const charging = Boolean(b.charging);
        const prev = usePowerStore.getState().charging;
        usePowerStore.setState({ supported: true, charging, level: typeof b.level === "number" ? b.level : null });
        if (log && prev !== charging) logDiag("power", charging ? "charging" : "on battery", { level: Math.round((b.level ?? 0) * 100) });
      };
      update(true);
      b.addEventListener("chargingchange", () => update(true));
      b.addEventListener("levelchange", () => update(false));
    })
    .catch(() => {
      usePowerStore.setState({ supported: false, charging: null });
      logDiag("power", "Battery state unavailable; treated as not charging");
    });
}

/** True only when the device says it's charging. */
export function isCharging(): boolean {
  return usePowerStore.getState().charging === true;
}
