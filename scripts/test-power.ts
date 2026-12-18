/**
 * Energy-policy checks (no browser, no model). Run: npm run test:power
 *
 * 1. Burst-then-rest read-ahead, simulated: playback at 2× with a device that
 *    makes audio 6× faster than real time. Generation must stop once the
 *    buffer is full and start again only below the low-water mark, and the
 *    chip must be idle most of the time. Compared with the old design
 *    (always topping up, then saving the whole book) in seconds of generation
 *    per minute of listening.
 * 2. Whole-book saving only when allowed (charger / setting / strain).
 * 3. Slowness detection (the browser's stand-in for a temperature reading).
 * 4. Rests, recycling, buffer targets.
 * 5. The word timer: `nextWordChange` is exactly where `wordAt` changes.
 */
import { BUFFER, bufferTargets, Hysteresis, restAfterMs, saveHold, shouldRecycle, StrainMeter, type BufferTargets } from "../lib/tts/power-policy";
import { nextWordChange, wordAt, type WordTime } from "../lib/tts/timing";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail !== undefined ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}

// ── 1. Burst, then rest ────────────────────────────────────────────────────

interface Sim {
  genSecs: number;
  listenSecs: number;
  bursts: number;
  minBuffer: number;
  maxBuffer: number;
  genWhileFull: number;
  underruns: number;
  idleShare: number;
}

/**
 * Seconds of listening simulated in 0.1 s steps. Sentences of 3 s of audio;
 * the device makes 1 s of audio in 1/`speed` s. `mode`: "bursts" (new), or
 * "old" (top up to 200 s always, and save the rest of the book whenever the
 * read-ahead is full, as before).
 */
function simulate(mode: "bursts" | "old", opts: { minutes: number; rate: number; speed: number; bookAudioMin: number; targets: BufferTargets }): Sim {
  const step = 0.1;
  const sentence = 3; // seconds of audio
  const total = Math.round((opts.bookAudioMin * 60) / sentence);
  const made = new Array<boolean>(total).fill(false);
  let playhead = 0; // seconds of audio into the book
  let working: { i: number; left: number } | null = null; // left: steps of work
  let wasFull = false;
  const h = new Hysteresis();
  const s: Sim = { genSecs: 0, listenSecs: 0, bursts: 0, minBuffer: Infinity, maxBuffer: 0, genWhileFull: 0, underruns: 0, idleShare: 0 };
  let started = false;
  const ready = () => {
    // Listening seconds ready from the playhead on.
    let i = Math.floor(playhead / sentence);
    if (i < total && !made[i]) return 0;
    let secs = (i + 1) * sentence - playhead;
    for (i++; i < total && made[i]; i++) secs += sentence;
    return { secs: secs / opts.rate, end: i >= total };
  };
  for (let t = 0; t < opts.minutes * 60; t += step) {
    const r = ready();
    const buffered = typeof r === "number" ? r : r.end ? Infinity : r.secs;
    if (started && wasFull) {
      s.minBuffer = Math.min(s.minBuffer, buffered);
      if (Number.isFinite(buffered)) s.maxBuffer = Math.max(s.maxBuffer, buffered);
    }
    // Pick work.
    if (!working) {
      const cur = Math.floor(playhead / sentence);
      let want: number | null = null;
      if (cur < total && !made[cur]) want = cur; // about to play: always urgent
      else if (mode === "bursts") {
        const change = h.update(buffered, opts.targets);
        if (change === "refill") s.bursts++;
        if (change === "full") wasFull = true;
        if (h.refilling) for (let i = cur; i < total && i * sentence - playhead < opts.targets.high * opts.rate; i++) if (!made[i]) { want = i; break; }
      } else {
        for (let i = cur; i < total && i * sentence - playhead < opts.targets.high * opts.rate; i++) if (!made[i]) { want = i; break; }
        if (want === null) want = made.findIndex((m) => !m); // the rest of the book
        if (want === -1) want = null;
      }
      if (want !== null) working = { i: want, left: Math.round(sentence / opts.speed / step) };
    }
    if (working) {
      if (mode === "bursts" && !h.refilling && working.i !== Math.floor(playhead / sentence)) s.genWhileFull += step;
      s.genSecs += step;
      working.left -= 1;
      if (working.left <= 0) {
        made[working.i] = true;
        working = null;
      }
    }
    // Play.
    const cur = Math.floor(playhead / sentence);
    if (cur >= total) break;
    if (made[cur]) {
      started = true;
      playhead += step * opts.rate;
      s.listenSecs += step;
    } else if (started) s.underruns++;
  }
  s.idleShare = 1 - s.genSecs / (opts.minutes * 60);
  return s;
}

console.log("Burst, then rest (simulated: 30 min at 2×, device 6× faster than real time, 10-hour book)");
{
  const opts = { minutes: 30, rate: 2, speed: 6, bookAudioMin: 600, targets: BUFFER.visible };
  const b = simulate("bursts", opts);
  const o = simulate("old", { ...opts, targets: { high: 200, low: 200 } });
  if (o.minBuffer === Infinity) o.minBuffer = 0;
  const perMin = (x: Sim) => +(x.genSecs / (x.listenSecs / 60)).toFixed(1);
  console.log("  bursts:", { ...b, genPerListenMin: perMin(b) });
  console.log("  old:   ", { ...o, genPerListenMin: perMin(o) });
  check("generation stops once the buffer is full (no work while resting)", b.genWhileFull === 0, b.genWhileFull);
  check("it refills in a few large bursts, not a trickle", b.bursts >= 3 && b.bursts <= 15, b.bursts);
  check("the buffer stays between the marks (never runs dry)", b.underruns === 0 && b.minBuffer >= BUFFER.visible.low - 4, { min: +b.minBuffer.toFixed(1), low: BUFFER.visible.low });
  check("the buffer never grows much past the high-water mark", b.maxBuffer <= BUFFER.visible.high + 3, { max: +b.maxBuffer.toFixed(1), high: BUFFER.visible.high });
  // Making 2× listening at 6× real time needs 1/3 of the time: the chip idles about two thirds of it.
  check("the chip idles most of the time", b.idleShare > 0.6, `${Math.round(b.idleShare * 100)}% idle`);
  // Listening needs 60 s × 2 / 6 = 20 s of work per minute; the first fill (4 min ahead) adds a little over 30 minutes.
  check("seconds of generation per listening minute ≈ only what listening needs", perMin(b) >= 20 && perMin(b) <= 23.5, `${perMin(b)} s/min (listening alone needs 20)`);
  check("the old design worked non-stop (whole-book saving)", o.idleShare < 0.05 && perMin(o) > 2.5 * perMin(b), { oldIdle: `${Math.round(o.idleShare * 100)}%`, oldPerMin: perMin(o), newPerMin: perMin(b) });
}
{
  // Seeking somewhere new empties the buffer: the next sentence is made at once (urgent), then a burst.
  const h = new Hysteresis();
  h.update(300, BUFFER.visible);
  check("full at the high-water mark", !h.refilling);
  check("no refill above the low-water mark", h.update(120, BUFFER.visible) === null && !h.refilling);
  check("refill below the low-water mark", h.update(80, BUFFER.visible) === "refill" && h.refilling);
  check("keeps filling until high again", h.update(200, BUFFER.visible) === null && h.refilling && h.update(240, BUFFER.visible) === "full");
}

// ── 2. Whole-book saving ───────────────────────────────────────────────────

console.log("\nWhole-book saving");
check("only while charging: waits on battery", saveHold({ setting: "charging", charging: false, forced: false, strain: 0 }) === "charger");
check("only while charging: unknown counts as not charging (Safari)", saveHold({ setting: "charging", charging: null, forced: false, strain: 0 }) === "charger");
check("only while charging: saves when plugged in", saveHold({ setting: "charging", charging: true, forced: false, strain: 0 }) === null);
check("always: saves on battery", saveHold({ setting: "always", charging: false, forced: false, strain: 0 }) === null);
check("never: never by itself", saveHold({ setting: "never", charging: true, forced: false, strain: 0 }) === "setting");
check("“Save now anyway” overrides the charger and the setting", saveHold({ setting: "never", charging: false, forced: true, strain: 0 }) === null);
check("a strained device holds saving even when forced", saveHold({ setting: "always", charging: true, forced: true, strain: 2 }) === "strain");

// ── 3. Slowness detection ──────────────────────────────────────────────────

console.log("\nSlowness detection (browser)");
{
  const m = new StrainMeter();
  for (let i = 0; i < 10; i++) m.add(500 + (i % 3) * 30, 3); // ~170 ms per audio second
  check("steady speed: no strain", m.level === 0, { baseline: Math.round(m.baseline ?? 0) });
  m.add(1600, 3);
  check("one slow sentence is not enough", m.level === 0);
  m.add(1700, 3);
  check("two clearly slow sentences: level 1", m.level === 1);
  m.add(2600, 3);
  m.add(2700, 3);
  check("two very slow sentences: level 2", m.level === 2);
  check("the usual speed isn't dragged up by slow sentences", (m.baseline ?? 0) < 200, Math.round(m.baseline ?? 0));
  for (let i = 0; i < 3; i++) m.add(520, 3);
  check("three normal sentences: one level down", m.level === 1);
  for (let i = 0; i < 3; i++) m.add(520, 3);
  check("and back to normal", m.level === 0);
  const before = m.level;
  m.add(5000, 0.4);
  m.add(5000, 1.2);
  check("short clips (fixed costs dominate) are ignored", m.level === before);
}

// ── 4. Rests, recycling, targets ───────────────────────────────────────────

console.log("\nRests, recycling, targets");
check("graphics chip: short breather between sentences", restAfterMs(800, "webgpu", 0) === 400 && restAfterMs(100, "webgpu", 0) === 150);
check("processor: no rest when all is well (finish the burst, then idle)", restAfterMs(800, "wasm", 0) === 0);
check("strained: rests as long as the work", restAfterMs(800, "wasm", 1) === 800 && restAfterMs(800, "webgpu", 1) === 800);
check("very strained: rests twice as long, capped", restAfterMs(800, "wasm", 2) === 1600 && restAfterMs(9000, "wasm", 2) === 8000);
check("no recycle before the limit", !shouldRecycle({ made: 50, limit: 96, priority: "soon", idleMs: 60_000 }));
check("recycle at the start of a burst", shouldRecycle({ made: 100, limit: 96, priority: "soon", idleMs: 60_000 }));
check("not in the middle of a burst", !shouldRecycle({ made: 100, limit: 96, priority: "soon", idleMs: 200 }));
check("never while you're waiting for a sentence", !shouldRecycle({ made: 1000, limit: 96, priority: "now", idleMs: 60_000 }));
check("mid-burst only far past the limit", shouldRecycle({ made: 288, limit: 96, priority: "soon", idleMs: 0 }));
check("background saving may recycle", shouldRecycle({ made: 96, limit: 96, priority: "background", idleMs: 0 }));
check("hidden page keeps more ready", bufferTargets({ hidden: true, strain: 0 }).high === BUFFER.hidden.high);
check("iPhone browsers keep more ready before a lock (same burst length)", bufferTargets({ hidden: false, strain: 0, suspendsWhenLocked: true }).low === 180 && BUFFER.visibleMobile.high - BUFFER.visibleMobile.low >= BUFFER.visible.high - BUFFER.visible.low);
check("strain shrinks the buffer", bufferTargets({ hidden: false, strain: 1 }).high === 120 && bufferTargets({ hidden: false, strain: 2 }).high === 60);

// ── 5. Word timer ──────────────────────────────────────────────────────────

console.log("\nWord timer");
{
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let wrong = 0;
  let wakes = 0;
  let frames = 0;
  for (let trial = 0; trial < 200; trial++) {
    const times: WordTime[] = [];
    let t = 0.05 + rnd() * 0.2;
    const n = 3 + Math.floor(rnd() * 20);
    for (let k = 0; k < n; k++) {
      const d = rnd() < 0.1 ? 0 : 0.08 + rnd() * 0.5; // some silent symbols
      times.push({ start: k, end: k + 1, t0: t, t1: t + d });
      t += d + rnd() * 0.25;
    }
    // Follow the clip by jumping from change to change, as the player's timer does.
    let x = 0;
    let shown = wordAt(times, x);
    for (;;) {
      const next = nextWordChange(times, x);
      if (next === null) break;
      wakes++;
      // Just before the change nothing changes; at it, the word does.
      if (wordAt(times, next - 1e-5) !== shown) wrong++;
      x = next + 1e-6;
      const now = wordAt(times, x);
      if (now === shown) wrong++;
      shown = now;
    }
    // Same clip followed every frame (60 Hz), the old way.
    frames += Math.ceil(t * 60);
    // After the last change, the last word stays lit to the end.
    if (wordAt(times, t) !== shown) wrong++;
  }
  check("timer lands exactly where the lit word changes (200 random sentences)", wrong === 0, `${wrong} misses`);
  check("one wake-up per word instead of one per frame", wakes < frames / 5, `${wakes} wake-ups vs ${frames} frames at 60 Hz`);
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
