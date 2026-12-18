/**
 * How hard the narrator works, and when it rests.
 *
 * Playing audio is cheap. Making it is not: every sentence is a run of the
 * Kokoro voice model on the graphics chip, the Neural Engine or the processor.
 * Left alone, the old design kept that chip busy for as long as a book was
 * open (read-ahead, then the whole rest of the book), which is what made the
 * Mac and the iPhone warm and drained their batteries.
 *
 * The rules here (pure functions, no browser APIs, so scripts/test-power.ts can
 * run them) are the same as the iPhone app's (NarrationEngine.swift):
 *
 * 1. Burst, then rest. Generate until there's `high` seconds of listening
 *    prepared ahead of you, then stop completely until it drops below `low`,
 *    then refill in one go. The chip spends most of the time idle and cools.
 *    The sentence about to play is always made at once, whatever the state.
 * 2. Whole-book saving only when it's cheap: by default only while charging.
 * 3. Back off when the device is struggling: in the browser there's no
 *    temperature reading, so a sentence that takes far longer than usual
 *    (`StrainMeter`) lengthens rests, shrinks the buffer and holds saving.
 */

/** "Save the whole book in the background" (Settings → Voice). */
export type BackgroundSave = "charging" | "always" | "never";

/** Why whole-book saving is waiting right now. */
export type SaveHold = "charger" | "setting" | "strain" | "low-power" | "thermal";

/** Listening time to keep prepared, in seconds of wall-clock listening (at the current speed). */
export interface BufferTargets {
  /** Stop generating once this much is ready. */
  high: number;
  /** Start again when less than this is ready. */
  low: number;
}

/**
 * Hidden page: keep more ready. iPhone/iPad browsers stop the page's code as
 * soon as the screen locks, so what's prepared at that moment is all a locked
 * phone has to play from: there the low-water mark is higher too (the bursts
 * are as long, they just start earlier). Strained: the chip is slow right now
 * (busy or hot); keep less, so it works less.
 */
export const BUFFER = {
  visible: { high: 240, low: 90 },
  visibleMobile: { high: 330, low: 180 },
  hidden: { high: 600, low: 240 },
  strained: { high: 120, low: 45 },
  hot: { high: 60, low: 25 },
} as const satisfies Record<string, BufferTargets>;

/** Test builds may shrink the targets to see several bursts in a short run (scripts/e2e-playback.mjs). */
let override: { visible?: BufferTargets; hidden?: BufferTargets } | null = null;
export function setBufferOverride(o: { visible?: BufferTargets; hidden?: BufferTargets } | null) {
  override = o;
}

export type Strain = 0 | 1 | 2;

export function bufferTargets(ctx: { hidden: boolean; strain: Strain; suspendsWhenLocked?: boolean }): BufferTargets {
  if (ctx.hidden) return override?.hidden ?? BUFFER.hidden;
  const base = override?.visible ?? (ctx.suspendsWhenLocked ? BUFFER.visibleMobile : BUFFER.visible);
  if (ctx.strain === 2) return { high: Math.min(base.high, BUFFER.hot.high), low: Math.min(base.low, BUFFER.hot.low) };
  if (ctx.strain === 1) return { high: Math.min(base.high, BUFFER.strained.high), low: Math.min(base.low, BUFFER.strained.low) };
  return base;
}

/** Fill to the high-water mark, then rest until below the low-water mark. */
export class Hysteresis {
  /** Starts filling (nothing is prepared yet). */
  refilling = true;
  /** Feed it the listening time prepared now; returns the change, if any. */
  update(buffered: number, t: BufferTargets): "full" | "refill" | null {
    if (this.refilling && buffered >= t.high) {
      this.refilling = false;
      return "full";
    }
    if (!this.refilling && buffered < t.low) {
      this.refilling = true;
      return "refill";
    }
    return null;
  }
}

/** Is whole-book saving allowed right now? `null` means yes; otherwise why not. */
export function saveHold(ctx: { setting: BackgroundSave; charging: boolean | null; forced: boolean; strain: Strain }): SaveHold | null {
  if (!ctx.forced && ctx.setting === "never") return "setting";
  // Unknown (Safari has no battery reading) counts as not charging.
  if (!ctx.forced && ctx.setting === "charging" && ctx.charging !== true) return "charger";
  if (ctx.strain === 2) return "strain";
  return null;
}

/**
 * Rest after a sentence (ms), unless the next one is needed at once.
 * The graphics chip always gets a short breather so the screen keeps drawing;
 * when the device is strained, rests grow with the work it just did.
 */
export function restAfterMs(workMs: number, device: "webgpu" | "wasm", strain: Strain): number {
  const base = device === "webgpu" ? Math.min(1500, Math.max(150, workMs * 0.5)) : 0;
  if (strain === 2) return Math.max(base, Math.min(8000, workMs * 2));
  if (strain === 1) return Math.max(base, Math.min(4000, workMs));
  return base;
}

/**
 * The browser has no temperature reading, but a warm or busy device shows up
 * as slower generation. Compares each sentence's work per second of audio
 * with this device's usual; two clearly slow sentences in a row raise the
 * level, three normal ones lower it again.
 */
export class StrainMeter {
  /** Usual ms of work per second of audio on this device. */
  baseline: number | null = null;
  level: Strain = 0;
  private slow = 0;
  private verySlow = 0;
  private calm = 0;

  /** Returns true when the level changed. */
  add(workMs: number, audioSecs: number): boolean {
    // Short clips are dominated by fixed per-sentence costs (a run of short lines of
    // dialogue would look "slow"); only sentences of 2.5 s or more are compared.
    if (!(audioSecs >= 2.5) || !(workMs > 0)) return false;
    const ratio = workMs / audioSecs;
    if (this.baseline === null) {
      this.baseline = ratio;
      return false;
    }
    const rel = ratio / this.baseline;
    const before = this.level;
    if (rel >= 2.5) {
      this.calm = 0;
      this.slow++;
      this.verySlow = rel >= 4 ? this.verySlow + 1 : 0;
      if (this.verySlow >= 2) this.level = 2;
      else if (this.slow >= 2 && this.level < 1) this.level = 1;
    } else {
      this.slow = 0;
      this.verySlow = 0;
      if (rel < 1.6) {
        // Learn the usual speed only from normal sentences (and quickly from faster ones).
        this.baseline = ratio < this.baseline ? this.baseline * 0.7 + ratio * 0.3 : this.baseline * 0.9 + ratio * 0.1;
        if (this.level > 0 && ++this.calm >= 3) {
          this.level = (this.level - 1) as Strain;
          this.calm = 0;
        }
      }
    }
    return this.level !== before;
  }
}

/**
 * Recycling the browser's voice worker frees the graphics memory the model
 * runtime keeps per sentence shape, but every restart reloads the model (a
 * burst of work). So: only at the start of a burst (the chip was resting
 * anyway), or for background saving, once `limit` sentences have been made;
 * mid-burst only far past it; never while you're waiting for a sentence.
 */
export function shouldRecycle(ctx: { made: number; limit: number; priority: "now" | "soon" | "background"; idleMs: number }): boolean {
  if (ctx.made < ctx.limit || ctx.priority === "now") return false;
  if (ctx.made >= ctx.limit * 3) return true;
  return ctx.priority === "background" || ctx.idleMs >= 3000;
}
