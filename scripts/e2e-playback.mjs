// End-to-end playback test with a fake voice model (no network, no real Kokoro).
//
//   npm run test:playback        (builds dist-pwa-fake/, then runs this)
//
// Serves dist-pwa-fake/, imports a generated multi-chapter PDF, and checks in
// headless Chromium: continuous playback across chunk boundaries, highlighting
// following the audio, seek/skip/pause/rate, playback surviving a simulated
// locked screen (page hidden, page timers frozen, voice worker suspended),
// watchdog recovery from a hung worker and a stuck audio element, resuming
// when the page becomes visible again, background auto-save filling
// IndexedDB, the reading position being persisted, and "Copy diagnostics".
//
// Energy (docs/BRIEF-heat-battery.md): read-ahead works in bursts (generation
// stops once the buffer is full and resumes at the low-water mark), nothing is
// saved in the background while "Only while charging" is set and the device
// isn't charging (the battery API is faked), no per-frame highlight loop, no
// word work while the page is hidden, and the energy counters in diagnostics.
//
// Uses the globally installed `playwright` and `pdf-lib` packages.
import { execSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(execSync("npm root -g").toString().trim() + "/");
const { chromium } = require("playwright");
const { PDFDocument, StandardFonts } = require("pdf-lib");

const DIST = path.resolve("dist-pwa-fake");
const OUT = path.resolve("test-results");
mkdirSync(OUT, { recursive: true });
if (!existsSync(path.join(DIST, "index.html"))) throw new Error("Run `npm run build:pwa-fake` first.");

const ONLY = process.argv[2]; // optional: run a single phase by name
const SECS_PER_CHAR = 0.03;
const SYNTH_MS = 300;
const RATE = 2;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const failures = [];
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!ok) failures.push(name);
}

// ── Static server ───────────────────────────────────────────────────────────
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm", ".gz": "application/gzip", ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = path.join(DIST, p);
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

// ── Test book ───────────────────────────────────────────────────────────────
async function makePdf() {
  const words =
    "the lighthouse keeper watched over a quiet harbor where boats returned each evening with salt on their sails and stories in their nets while gulls circled above the old stone pier and children counted the waves that broke against the rocks below".split(
      " ",
    );
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const sentence = () => {
    const n = 7 + Math.floor(rnd() * 16);
    const w = Array.from({ length: n }, () => words[Math.floor(rnd() * words.length)]);
    w[0] = w[0][0].toUpperCase() + w[0].slice(1);
    return w.join(" ") + ".";
  };
  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page;
  let y = 0;
  const newPage = () => {
    page = doc.addPage([612, 792]);
    y = 730;
  };
  const line = (text, font, size, gap) => {
    if (y < 72) newPage();
    page.drawText(text, { x: 72, y, size, font });
    y -= gap;
  };
  const wrap = (text, font, size) => {
    const out = [];
    let cur = "";
    for (const w of text.split(" ")) {
      const next = cur ? cur + " " + w : w;
      if (font.widthOfTextAtSize(next, size) > 468) {
        out.push(cur);
        cur = w;
      } else cur = next;
    }
    if (cur) out.push(cur);
    return out;
  };
  for (let c = 1; c <= 3; c++) {
    newPage();
    line(`Chapter ${c}`, bold, 22, 40);
    for (let p = 0; p < 22; p++) {
      const para = Array.from({ length: 3 + Math.floor(rnd() * 3) }, sentence).join(" ");
      for (const l of wrap(para, body, 12)) line(l, body, 12, 16);
      y -= 12;
    }
  }
  const bytes = await doc.save();
  const file = path.join(OUT, "test-book.pdf");
  writeFileSync(file, bytes);
  return file;
}

// ── Page helpers (installed before the app loads) ───────────────────────────
const INIT = `
  window.__fakeConfig = { initMs: 400, synthMs: ${SYNTH_MS}, secsPerChar: ${SECS_PER_CHAR} };
  (() => {
    const realST = window.setTimeout.bind(window), realSI = window.setInterval.bind(window);
    const T = (window.__timers = { frozen: false, queue: [] });
    window.setTimeout = function (fn, ms, ...args) {
      if (typeof fn !== "function") return realST(fn, ms);
      return realST(() => { if (T.frozen) T.queue.push(() => fn(...args)); else fn(...args); }, ms);
    };
    window.setInterval = function (fn, ms, ...args) {
      return realSI(() => { if (!T.frozen) fn(...args); }, ms);
    };
    window.__freeze = () => { T.frozen = true; };
    window.__unfreeze = () => { T.frozen = false; for (const f of T.queue.splice(0)) realST(f, 0); };
    // A fake battery (Chromium's navigator.getBattery), on battery until the test plugs it in.
    const bat = new EventTarget();
    Object.assign(bat, { charging: false, level: 0.8, chargingTime: Infinity, dischargingTime: 7200 });
    Object.defineProperty(navigator, "getBattery", { configurable: true, value: () => Promise.resolve(bat) });
    window.__setCharging = (c) => { bat.charging = c; bat.dispatchEvent(new Event("chargingchange")); };
    // Count animation-frame requests (the old highlight asked for one every frame while playing).
    const realRAF = window.requestAnimationFrame.bind(window);
    window.__raf = 0;
    window.requestAnimationFrame = (cb) => { window.__raf++; return realRAF(cb); };
    window.__setHidden = (h) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      document.dispatchEvent(new Event("visibilitychange"));
    };
  })();
`;

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE.replace(/\/$/, "") });
await context.addInitScript(INIT);
let page = await context.newPage();
const consoleErrors = [];
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
page.on("pageerror", (e) => consoleErrors.push(String(e)));

const ev = (fn, arg) => page.evaluate(fn, arg);
const state = () =>
  ev(() => {
    const t = window.__narrateTest;
    const p = t.player.getState();
    const active = document.querySelector('[data-active="true"]');
    return {
      status: p.status,
      index: p.index,
      word: p.word,
      activeSeg: active ? Number(active.getAttribute("data-seg")) : null,
      ct: t.audio.currentTime,
      paused: t.audio.paused,
      loop: t.audio.loop,
      rate: t.audio.playbackRate,
      srcSets: t.srcSets(),
      now: performance.now(),
    };
  });
const logSince = (t) => ev((t) => window.__narrateTest.log.filter((e) => e.t >= t), t);
const logClock = () => ev(() => {
  const l = window.__narrateTest.log;
  return l.length ? l[l.length - 1].t : 0;
});
const job = (id) => ev((id) => window.__narrateTest.offline.getState().jobs[id] ?? null, id);
const sessionMode = () => ev(() => {
  const n = window.__narrateTest.narrator;
  return n.fallbackActive ? "fallback" : (n.session?.health().mode ?? "none");
});
const diagEvents = () => ev(() => JSON.parse(localStorage.getItem("narrate-diagnostics") ?? '{"events":[]}').events);

async function waitFor(fn, timeout, what) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}


try {
  // ── Import ────────────────────────────────────────────────────────────────
  const pdf = await makePdf();
  await page.goto(BASE);
  await page.waitForSelector('input[type="file"]', { state: "attached" });
  await page.setInputFiles('input[type="file"]', pdf);
  await waitFor(async () => /^#edit-/.test(await ev(() => location.hash)), 30000, "import");
  const bookId = (await ev(() => location.hash)).replace("#edit-", "");
  await ev((id) => (location.hash = `#book-${id}`), bookId);
  await page.waitForSelector("[data-seg]");
  const segs = await ev(() => window.__narrateTest.narrator.index.segments.map((s) => [s.text.length, s.isHeading, s.endsBlock, s.text]));
  const chapters = new Set(await ev(() => window.__narrateTest.narrator.index.segments.map((s) => s.chapterIndex))).size;
  const uniqueTexts = new Set(segs.map((s) => s[3])).size;
  results.book = { sentences: segs.length, unique: uniqueTexts, chapters, audioMinutes: +(segs.reduce((a, s) => a + Math.max(0.4, s[0] * SECS_PER_CHAR), 0) / 60).toFixed(1) };
  console.log("book", results.book);
  const expected = (i) => Math.max(0.4, segs[i][0] * SECS_PER_CHAR) + (segs[i][1] ? 0.75 : segs[i][2] ? 0.32 : 0);

  // ── Phase 1: start + continuous playback ──────────────────────────────────
  // Small read-ahead marks (listening seconds) so several bursts fit in this phase; on battery at first.
  const HIGH = 30;
  const LOW = 12;
  const CHARGE_AT = 62_000;
  await ev(([h, l]) => window.__narrateTest.setBufferOverride({ visible: { high: h, low: l } }), [HIGH, LOW]);
  await ev((r) => window.__narrateTest.settings.getState().set({ rate: r }), RATE);
  check("background saving defaults to only while charging", (await ev(() => window.__narrateTest.settings.getState().backgroundSave)) === "charging");
  const t0 = await logClock();
  const clickAt = Date.now();
  await page.click('button[aria-label="Play"]');
  await waitFor(async () => (await state()).status === "playing", 20000, "first playing");
  results.firstPlayMs = Date.now() - clickAt;
  check("starts playing (model load + first sentence)", true, `${results.firstPlayMs} ms incl. fake 400 ms model load`);
  const engineDevice = await ev(() => window.__narrateTest.kokoro.getState().device);
  results.device = engineDevice;

  // Record every word the highlight lands on (word-by-word timing from the voice's durations).
  await ev(() => {
    window.__wordLog = [];
    window.__narrateTest.player.subscribe((s, prev) => {
      if (s.word && s.word !== prev.word) window.__wordLog.push([s.index, s.word[0], s.word[1]]);
    });
  });

  // Sample highlight vs player index while playing.
  let mismatches = 0;
  let samples = 0;
  let pauseTested = false;
  let charging = false;
  const onBattery = { samples: 0, running: 0, held: new Set(), backgroundSentences: 0 };
  let chargedAt = 0;
  let savingAfterCharge = null;
  const rafStart = await ev(() => [window.__raf, performance.now()]);
  let rafRate = null;
  const p1Start = Date.now();
  while (Date.now() - p1Start < 100_000) {
    const s = await state();
    samples++;
    if (s.status === "playing" && s.activeSeg !== s.index) mismatches++;
    const j = await job(bookId);
    if (!charging) {
      const e = await ev(() => window.__narrateTest.energy());
      onBattery.samples++;
      if (j?.running) onBattery.running++;
      onBattery.held.add(j?.held ?? null);
      onBattery.backgroundSentences = e.sentences.background;
      if (Date.now() - p1Start >= CHARGE_AT) {
        const [n, t] = await ev(() => [window.__raf, performance.now()]);
        rafRate = +(((n - rafStart[0]) / (t - rafStart[1])) * 1000).toFixed(2);
        charging = true;
        chargedAt = Date.now();
        results.onBattery = { ...onBattery, held: [...onBattery.held] };
        await ev(() => window.__setCharging(true));
      }
    } else if (!savingAfterCharge && j?.running) {
      savingAfterCharge = { ms: Date.now() - chargedAt, held: j.held ?? null };
    }
    if (charging && !pauseTested && j?.running && j.auto && j.done < j.total - 20) {
      // "Pause saving" from the offline popover, then "Continue saving".
      pauseTested = true;
      await page.click('button[aria-label="Offline narration"]');
      await page.getByRole("button", { name: "Pause saving" }).click();
      await sleep(300);
      const a = await job(bookId);
      const flag = await ev((id) => JSON.parse(localStorage.getItem("narrate-autosave-paused") ?? "{}")[id] === true, bookId);
      await sleep(2500);
      const b = await job(bookId);
      await page.getByRole("button", { name: "Continue saving" }).click();
      await sleep(1500);
      const c = await job(bookId);
      await page.keyboard.press("Escape");
      results.pauseSaving = { runningAfterPause: a.running, pausedFlag: flag, doneDuringPause: b.done - a.done, runningAfterContinue: c.running };
      check("auto-save can be paused and continued from the offline popover", !a.running && flag && b.done - a.done <= 1 && c.running, results.pauseSaving);
    }
    await sleep(700);
  }
  if (!pauseTested) check("auto-save was running during playback (to test pausing)", false, await job(bookId));
  check(
    "on battery with “Only while charging”: no background saving",
    onBattery.samples > 20 && onBattery.running === 0 && onBattery.backgroundSentences === 0 && results.onBattery.held.includes("charger"),
    results.onBattery,
  );
  check("plugging in starts background saving", savingAfterCharge !== null && savingAfterCharge.ms < 5000, savingAfterCharge);
  check("no per-frame loop while playing (animation frames per second)", rafRate !== null && rafRate < 5, `${rafRate}/s`);
  {
    // Burst, then rest: in the battery-only window, find each "full" and the next "refill".
    const origin = await ev(() => performance.timeOrigin);
    const synths = (await ev(() => window.__narrateTest.workerLog.filter((m) => m.type === "synth").map((m) => m.t))).map((t) => origin + t);
    const evs = (await diagEvents()).filter((e) => (e.k === "readahead-full" || e.k === "readahead-refill") && e.t >= clickAt && e.t <= chargedAt);
    const rests = [];
    for (let k = 0; k < evs.length; k++) {
      if (evs[k].k !== "readahead-full") continue;
      const next = evs.slice(k + 1).find((e) => e.k === "readahead-refill");
      const until = next ? next.t : chargedAt;
      // Sentences already asked for when the buffer filled may still arrive in the first moments.
      const during = synths.filter((t) => t > evs[k].t + 2000 && t < until).length;
      rests.push({ fullAt: evs[k].d.bufferSecs, refillAt: next ? next.d.bufferSecs : null, restSecs: +((until - evs[k].t) / 1000).toFixed(1), synthsWhileResting: during });
    }
    const refills = rests.filter((r) => r.refillAt !== null);
    results.bursts = { high: HIGH, low: LOW, rests, synthsTotalOnBattery: synths.filter((t) => t >= clickAt && t <= chargedAt).length };
    console.log("bursts", results.bursts);
    check("generation stops once the read-ahead is full", rests.length >= 2 && rests.every((r) => r.synthsWhileResting === 0 && r.fullAt >= HIGH), rests);
    check("and resumes at the low-water mark", refills.length >= 1 && refills.every((r) => r.refillAt <= LOW && r.refillAt >= LOW - 4 && r.restSecs > 10), refills);
  }
  await ev(() => window.__narrateTest.setBufferOverride(null));
  const p1 = await logSince(t0);
  const changes = p1.filter((e) => e.e === "player" && e.status === "playing");
  const segTimes = [];
  for (const e of changes) if (!segTimes.length || segTimes[segTimes.length - 1].index !== e.index) segTimes.push(e);
  let worstExtra = 0;
  let wall = 0;
  let audio = 0;
  let nonSequential = 0;
  for (let k = 1; k < segTimes.length; k++) {
    const a = segTimes[k - 1];
    const b = segTimes[k];
    if (b.index !== a.index + 1) {
      nonSequential++;
      continue;
    }
    const w = (b.t - a.t) / 1000;
    const x = expected(a.index) / RATE;
    wall += w;
    audio += x;
    worstExtra = Math.max(worstExtra, w - x);
  }
  const loadingAfterStart = p1.filter((e) => e.e === "player" && e.status === "loading" && e.t > (changes[0]?.t ?? Infinity)).length;
  const srcChanges = p1.filter((e) => e.e === "src").length;
  const endedEvents = p1.filter((e) => e.e === "audio:ended").length;
  // Silence between one chunk ending and the next one actually playing.
  const boundaryGapsMs = [];
  p1.forEach((e, k) => {
    if (e.e !== "audio:ended") return;
    const next = p1.slice(k + 1).find((x) => x.e === "audio:playing");
    if (next) boundaryGapsMs.push(next.t - e.t);
  });
  results.phase1 = {
    seconds: 100,
    sentencesPlayed: segTimes.length,
    srcChanges,
    endedEvents,
    boundaryGapsMs,
    wallSecs: +wall.toFixed(1),
    expectedSecs: +audio.toFixed(1),
    worstExtraDelaySecs: +worstExtra.toFixed(2),
    nonSequential,
    underruns: loadingAfterStart,
    highlightMismatches: `${mismatches}/${samples}`,
  };
  console.log("phase1", results.phase1);
  check("plays sentence after sentence in order", nonSequential === 0 && segTimes.length > 40, results.phase1.sentencesPlayed);
  check("several sentences per audio source (chunked)", srcChanges < segTimes.length / 3, `${srcChanges} sources for ${segTimes.length} sentences`);
  check("no buffer underruns once started", loadingAfterStart === 0, loadingAfterStart);
  check("timing matches audio length (no stalls between sentences)", worstExtra < 0.6 && Math.abs(wall - audio) / audio < 0.05, `wall ${wall.toFixed(1)} s vs audio ${audio.toFixed(1)} s, worst extra ${worstExtra.toFixed(2)} s`);
  check("highlight follows the spoken sentence", mismatches <= 1, `${mismatches} of ${samples} samples off`);
  {
    // Word by word: within each sentence the lit word only moves forward, and (for sentences
    // heard from start to end) nearly every word gets its turn.
    const log = await ev(() => window.__wordLog);
    const bySentence = new Map();
    for (const [i, a] of log) (bySentence.get(i) ?? bySentence.set(i, []).get(i)).push(a);
    const indexes = [...bySentence.keys()].sort((x, y) => x - y).slice(1, -1); // whole sentences only
    let backwards = 0;
    let shown = 0;
    let total = 0;
    for (const i of indexes) {
      const starts = bySentence.get(i);
      for (let k = 1; k < starts.length; k++) if (starts[k] < starts[k - 1]) backwards++;
      if (segs[i][1]) continue; // headings are short
      shown += new Set(starts).size;
      total += (segs[i][3].match(/\S+/g) ?? []).length;
    }
    results.words = { sentences: indexes.length, backwards, shown, total };
    check("word highlight moves forward word by word", indexes.length > 20 && backwards === 0, results.words);
    check("word highlight reaches nearly every word", total > 0 && shown / total > 0.85, `${shown} of ${total} words lit`);
  }

  // Validate the current chunk decodes to its full length.
  const decoded = await ev(async () => {
    const a = window.__narrateTest.audio;
    const buf = await (await fetch(a.src)).arrayBuffer();
    const ctx = new OfflineAudioContext(1, 24000, 24000);
    const audioBuf = await ctx.decodeAudioData(buf.slice(0));
    const d = audioBuf.getChannelData(0);
    let silentWindows = 0;
    const win = Math.round(audioBuf.sampleRate * 0.05);
    for (let i = 0; i + win < d.length; i += win) {
      let e = 0;
      for (let j = i; j < i + win; j++) e += d[j] * d[j];
      if (Math.sqrt(e / win) < 0.001) silentWindows++;
    }
    return { elementDuration: a.duration, decodedDuration: audioBuf.duration, bytes: buf.byteLength, silentWindows };
  });
  results.chunkDecode = decoded;
  check("chunk decodes fully (element and decoder agree)", Math.abs(decoded.elementDuration - decoded.decodedDuration) < 0.25 && decoded.decodedDuration > 10, decoded);

  // ── Phase 2: locked screen (hidden page, timers frozen, worker suspended) ─
  if (!ONLY || ONLY === "locked") {
    await ev(() => window.__narrateTest.setFake({ pause: true }));
    const before = await state();
    const tl = await logClock();
    const wordsBefore = await ev(() => window.__wordLog.length);
    await ev(() => {
      window.__setHidden(true);
      window.__freeze();
    });
    await sleep(75_000);
    const during = await state();
    const wordsWhileHidden = (await ev(() => window.__wordLog.length)) - wordsBefore;
    const lockedLog = await logSince(tl);
    await ev(() => {
      window.__unfreeze();
      window.__setHidden(false);
    });
    await ev(() => window.__narrateTest.setFake({ pause: false }));
    const advanced = during.index - before.index;
    const srcDuring = lockedLog.filter((e) => e.e === "src").length;
    const loadingDuring = lockedLog.filter((e) => e.e === "player" && e.status === "loading").length;
    results.locked = { secs: 75, sentencesAdvanced: advanced, chunkStartsWhileLocked: srcDuring, loading: loadingDuring, statusAtEnd: during.status, audioPaused: during.paused };
    console.log("locked", results.locked);
    check("keeps playing with timers frozen and the worker suspended", advanced > 15 && during.status === "playing" && !during.paused, results.locked);
    check("crosses chunk boundaries without page timers", srcDuring >= 1, `${srcDuring} new chunks started from 'ended'`);
    check("no word highlighting work while the page is hidden", wordsWhileHidden <= 1, `${wordsWhileHidden} word changes while hidden`);
  }

  // ── Phase 3: transport ────────────────────────────────────────────────────
  {
    const s0 = await state();
    await page.keyboard.press("ArrowRight");
    const tNext = Date.now();
    await waitFor(async () => {
      const s = await state();
      return s.index === s0.index + 1 && s.status === "playing" && !s.paused;
    }, 5000, "next sentence");
    results.nextMs = Date.now() - tNext;
    const s1 = await state();
    await page.keyboard.press("ArrowLeft");
    await waitFor(async () => (await state()).index === s1.index - 1, 5000, "previous sentence");
    // Click a sentence further on (likely already prepared).
    const target = s1.index + 25;
    await page.evaluate((n) => document.querySelector(`[data-seg="${n}"]`)?.scrollIntoView(), target);
    const tSeek = Date.now();
    await page.click(`[data-seg="${target}"]`);
    await waitFor(async () => {
      const s = await state();
      return s.index === target && s.status === "playing" && !s.paused;
    }, 10000, "seek by click");
    results.seekMs = Date.now() - tSeek;
    await sleep(3000);
    const sAfter = await state();
    check("next / previous / click-to-seek work while playing", sAfter.index >= target && sAfter.status === "playing", { nextMs: results.nextMs, seekMs: results.seekMs });
    // Rate change applies live.
    await ev(() => window.__narrateTest.settings.getState().set({ rate: 1.5 }));
    await sleep(500);
    const r = await state();
    check("speed change applies to the playing audio", Math.abs(r.rate - 1.5) < 0.01, r.rate);
    await ev((x) => window.__narrateTest.settings.getState().set({ rate: x }), RATE);
    // Pause / resume keeps the place.
    await page.click('button[aria-label="Pause"]');
    await sleep(800);
    const paused = await state();
    const saved = await ev((id) => JSON.parse(localStorage.getItem("narrate-progress")).state.progress[id].position.segment, bookId);
    check("pause stops audio and saves the position", paused.status === "paused" && paused.paused && saved === paused.index, { status: paused.status, saved, index: paused.index });
    const tPlay = Date.now();
    await page.click('button[aria-label="Play"]');
    await waitFor(async () => (await state()).status === "playing", 5000, "resume");
    results.resumeMs = Date.now() - tPlay;
    const resumed = await state();
    check("play resumes at the same sentence", resumed.index === paused.index, { from: paused.index, at: resumed.index, ms: results.resumeMs });
  }

  // ── Phase 4: watchdog — stuck audio element (playhead frozen, no events) ──
  {
    const tl = await logClock();
    await ev(() => (window.__narrateTest.audio.playbackRate = 0));
    const tStuck = Date.now();
    await waitFor(async () => (await diagEvents()).some((e) => e.k === "recovered" && e.t >= tStuck), 30000, "recovery from frozen playhead");
    results.stuckAudioRecoverMs = Date.now() - tStuck;
    const ds = (await diagEvents()).filter((e) => e.t >= Date.now() - results.stuckAudioRecoverMs - 2000).map((e) => `${e.k}${e.m ? `: ${e.m}` : ""}`);
    const s = await state();
    check("watchdog recovers a frozen playhead (level 1)", s.status === "playing" && s.rate === RATE, { ms: results.stuckAudioRecoverMs, events: ds });
    void tl;
  }

  // ── Phase 5: resume on becoming visible ───────────────────────────────────
  {
    await ev(() => {
      window.__setHidden(true);
      window.__freeze(); // the watchdog can't run, like a suspended page
      window.__narrateTest.audio.playbackRate = 0;
    });
    await sleep(6000);
    const stuck = await state();
    await ev(() => window.__setHidden(false)); // timers still frozen: only the visibility handler can help
    await sleep(1500);
    const after = await state();
    await ev(() => window.__unfreeze());
    const evs = (await diagEvents()).filter((e) => e.k === "resume-visible");
    check("resumes when the page becomes visible again", evs.length > 0 && after.rate === RATE && after.ct > 0 && !after.paused, { stuckAt: stuck.index, resumedAt: after.index, events: evs.slice(-1) });
  }

  // ── Phase 6: watchdog — hung voice worker, fixed by a restart (level 2) ───
  // Switching voice means nothing is prepared, so playback has to wait for the (hung) voice.
  {
    await ev(() => window.__narrateTest.setFake({ hang: true }));
    const t1 = Date.now();
    await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "af_bella"));
    await waitFor(async () => (await diagEvents()).some((e) => e.k === "stall" && e.t >= t1), 60000, "stall detected");
    results.hungWorkerDetectMs = Date.now() - t1;
    await ev(() => window.__narrateTest.setFake({ hang: false })); // a restarted worker will work again
    await waitFor(async () => (await sessionMode()) === "playing" && (await state()).status === "playing", 90000, "recovery from hung worker");
    results.hungWorkerRecoverMs = Date.now() - t1;
    await waitFor(async () => (await diagEvents()).some((e) => e.k === "recovered" && e.t >= t1), 10000, "recovered event");
    const ds = (await diagEvents()).filter((e) => e.t >= t1).map((e) => `${e.k}${e.m ? `: ${e.m}` : ""}`);
    check("watchdog restarts a hung voice worker and carries on", ds.some((x) => x.startsWith("worker-restart")) && ds.includes("recovered"), {
      detectMs: results.hungWorkerDetectMs,
      recoverMs: results.hungWorkerRecoverMs,
      events: ds,
    });
  }

  // ── Phase 7: worker stays hung: device voice for that sentence (level 3), then back ─
  {
    await ev(() => window.__narrateTest.setFake({ hang: true }));
    const t1 = Date.now();
    const at = (await state()).index;
    await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "bf_emma"));
    await waitFor(async () => (await diagEvents()).some((e) => e.k === "fallback-voice" && e.t >= t1), 150000, "device-voice fallback");
    results.fallbackMs = Date.now() - t1;
    await ev(() => window.__narrateTest.setFake({ hang: false }));
    await waitFor(async () => (await sessionMode()) === "playing" && (await state()).index > at, 120000, "narrator playing again after fallback");
    results.afterFallbackMs = Date.now() - t1;
    const ds = (await diagEvents()).filter((e) => e.t >= t1).map((e) => `${e.k}${e.m ? `: ${e.m}` : ""}`);
    check("falls back to the device voice for a stuck sentence, then the narrator continues", ds.some((x) => x.startsWith("fallback-voice")), {
      fallbackMs: results.fallbackMs,
      backToNarratorMs: results.afterFallbackMs,
      events: ds,
    });
    // Back to the original voice for the auto-save check.
    await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "af_heart"));
  }

  // ── Phase 7b: the system pauses the audio (call, headphones): respected, not fought ─
  {
    await waitFor(async () => (await sessionMode()) === "playing", 30000, "playing before outside pause");
    await sleep(2000);
    const t1 = Date.now();
    await ev(() => window.__narrateTest.audio.pause());
    await sleep(12000); // longer than the watchdog's limit
    const s = await state();
    const ds = (await diagEvents()).filter((e) => e.t >= t1).map((e) => e.k);
    check("an outside pause leaves the player paused (no fighting it)", s.status === "paused" && s.paused && !ds.includes("stall"), { status: s.status, events: ds });
    if ((await state()).status !== "playing") await page.click('button[aria-label="Play"]');
    await waitFor(async () => (await state()).status === "playing", 5000, "play after outside pause");
  }

  // ── Phase 7c: end of the book ─────────────────────────────────────────────
  {
    const total = await ev(() => window.__narrateTest.player.getState().total);
    await ev((n) => window.__narrateTest.narrator.seek(n), total - 3);
    await waitFor(async () => (await state()).status === "ended", 60000, "end of book");
    const s = await state();
    check("reaches the end of the book and stops", s.status === "ended" && s.index === total - 1, { index: s.index, total });
    await ev((n) => window.__narrateTest.narrator.seek(n, { autoplay: true }), 160);
    await waitFor(async () => (await state()).status === "playing", 5000, "play again");
  }

  // ── Phase 8: auto-save filled IndexedDB ───────────────────────────────────
  {
    const t1 = Date.now();
    await waitFor(async () => {
      const j = await job(bookId);
      return j && j.voice === "af_heart" && j.done >= j.total && !j.running;
    }, 240000, "auto-save to finish");
    const j = await job(bookId);
    const idbCount = await ev(
      (id) =>
        new Promise((resolve) => {
          const req = indexedDB.open("narrate-audio");
          req.onsuccess = () => {
            const db = req.result;
            const keys = db.transaction("clips").objectStore("clips").getAllKeys();
            keys.onsuccess = () => resolve(keys.result.filter((k) => String(k).startsWith(`${id}|af_heart|`)).length);
          };
        }),
      bookId,
    );
    results.autosave = { job: j, idbClips: idbCount, uniqueSentences: uniqueTexts, waitedMs: Date.now() - t1 };
    const autoEvents = (await diagEvents()).filter((e) => e.k.startsWith("autosave")).map((e) => e.k);
    check("auto-save stores every sentence in IndexedDB", idbCount >= uniqueTexts, { ...results.autosave, autoEvents });
    await page.click('button[aria-label="Offline narration"]');
    const text = await page.locator("[data-radix-popper-content-wrapper]").innerText();
    check("offline popover shows the book as saved", /Ready to listen offline/.test(text), text.split("\n")[0]);
    await page.keyboard.press("Escape");
  }

  // ── Phase 9: position survives a reload ───────────────────────────────────
  results.energyBeforeReload = await ev(() => window.__narrateTest.energy());
  {
    await page.click('button[aria-label="Pause"]').catch(() => {});
    await sleep(500);
    const before = await state();
    await page.reload();
    await page.waitForSelector("[data-seg]");
    await sleep(500);
    const after = await state();
    check("reopens at the saved sentence after reload", after.index === before.index, { before: before.index, after: after.index });
  }

  // ── Phase 10: diagnostics ─────────────────────────────────────────────────
  {
    await page.click('button[aria-label="Settings"]');
    await page.getByRole("button", { name: "Copy diagnostics" }).click();
    await sleep(500);
    const clip = await ev(() => navigator.clipboard.readText());
    writeFileSync(path.join(OUT, "diagnostics.txt"), clip);
    const kinds = {};
    for (const m of clip.matchAll(/^\s+\d{4}-\d\d-\d\d [\d:]+Z\s+(\S+)/gm)) kinds[m[1]] = (kinds[m[1]] ?? 0) + 1;
    results.diagnostics = { chars: clip.length, kinds };
    check("Copy diagnostics puts a report on the clipboard", /Narrate diagnostics/.test(clip) && /Events/.test(clip) && /Generation/.test(clip), results.diagnostics);
    const energyLine = clip.split("\n").find((l) => l.trim().startsWith("Energy:")) ?? "";
    const energy = await ev(() => window.__narrateTest.energy());
    results.energy = energy;
    console.log("energy", energy);
    check(
      "diagnostics include energy counters (generation per listening minute, reloads, buffer, battery)",
      /genSecsPerListeningMin/.test(energyLine) &&
        /reloads/.test(energyLine) &&
        /charging/.test(energyLine) &&
        energy.genSecsPerListeningMin > 0 &&
        energy.listeningMin > 1 &&
        // Kept across the reload (totals live in localStorage).
        energy.sentences.readAhead >= results.energyBeforeReload.sentences.readAhead,
      { perListeningMin: energy.genSecsPerListeningMin, readAheadOnly: energy.readAheadSecsPerListeningMin, reloads: energy.reloads, reasons: energy.reloadReasons, listeningMin: energy.listeningMin },
    );
    const saveSetting = await page.getByRole("combobox", { name: "Save the whole book in the background" }).innerText();
    check("Settings shows 'Save the whole book in the background'", /Only while charging/.test(saveSetting), saveSetting);
    const voiceRunsOn = await page.getByRole("combobox", { name: "Voice runs on" }).innerText();
    check("Settings shows 'Voice runs on'", /Automatic/.test(voiceRunsOn), voiceRunsOn);
  }
} catch (e) {
  failures.push(`crashed: ${e.message}`);
  console.error(e);
  await page.screenshot({ path: path.join(OUT, "failure.png") }).catch(() => {});
} finally {
  results.consoleErrors = consoleErrors.slice(0, 20);
  writeFileSync(path.join(OUT, "e2e-results.json"), JSON.stringify(results, null, 2));
  await browser.close();
  server.close();
  console.log(`\n${failures.length ? `${failures.length} FAILED: ${failures.join("; ")}` : "ALL PASSED"}`);
  console.log(`details: ${path.join(OUT, "e2e-results.json")}`);
  process.exit(failures.length ? 1 : 0);
}
