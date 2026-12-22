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
// Passages (docs/BRIEF-voice-integration.md): the fake worker runs the real
// worker's code on fake model output (a duration per token, several sentences
// per pass). Checked: no passage made twice, a starter first and then the
// regular plan, sentence by sentence when a passage can't be split, pauses as
// planned (measured in the audio itself), a pronunciation fix remaking only
// the passages it touches, and audio from before passages being cleared out.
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
const RARE = "vicarage";
const LIVELY = "af_heart^af_jessica*0.35";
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
      const sentences = Array.from({ length: 3 + Math.floor(rnd() * 3) }, sentence);
      // One word that occurs once in the book, for the pronunciation fix.
      if (c === 2 && p === 9) sentences[1] = `The keeper walked to the ${RARE} that evening.`;
      const para = sentences.join(" ");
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

/** What the voice worker made: { key, voice, starter, sentences, passes, apart, clips, t }. */
const made = () => ev(() => window.__narrateTest.workerLog.filter((m) => m.type === "synth"));
/** Keys of the stored clips of a book (and voice), from IndexedDB itself. */
const storedKeys = (prefix) =>
  ev(
    (prefix) =>
      new Promise((resolve) => {
        const req = indexedDB.open("narrate-audio");
        req.onsuccess = () => {
          const keys = req.result.transaction("clips").objectStore("clips").getAllKeys();
          keys.onsuccess = () => {
            req.result.close();
            resolve(keys.result.map(String).filter((k) => k.startsWith(prefix)));
          };
        };
      }),
    prefix,
  );
/** Clip keys the book's regular plan needs for a voice (null while the text is still being prepared). */
const wantedKeys = (bookId, voice) =>
  ev(
    ([bookId, voice]) => {
      const n = window.__narrateTest.narrator;
      const book = n.speechFor(n.index, voice);
      const out = [];
      for (let i = 0; i < book.length; i++) {
        const refs = book.clips(i);
        if (!refs) return null;
        for (const r of refs) out.push(`${bookId}|${voice}|${r.key}`);
      }
      return out;
    },
    [bookId, voice],
  );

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
  // Audio as an earlier version stored it: one clip per sentence, keyed by a hash of its text. 60 for this book, 1 for another.
  await ev(async (id) => {
    const put = (name, store, value) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onupgradeneeded = () => req.result.createObjectStore(store);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const tx = req.result.transaction(store, "readwrite");
          for (let k = 0; k < 60; k++) tx.objectStore(store).put(value, `${id}|af_heart|old${k.toString(36)}hash`);
          tx.objectStore(store).put(value, "another-book|af_heart|oldhash");
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
        };
      });
    await put("narrate-audio", "clips", new Blob([new Uint8Array(1000)], { type: "audio/mpeg" }));
    await put("narrate-timings", "timings", { v: 1, sr: 24000, parts: [] });
  }, bookId);
  await ev((id) => (location.hash = `#book-${id}`), bookId);
  await page.waitForSelector("[data-seg]");
  {
    const toast = await page.waitForSelector("text=Improved narration", { timeout: 5000 }).then((x) => x.innerText(), () => null);
    const left = await waitFor(async () => {
      const k = await storedKeys("");
      return k.some((x) => x.startsWith(bookId)) ? null : k;
    }, 5000, "old audio to be cleared");
    check("a book's audio from before passages is cleared out when it's opened, and the page says so", Boolean(toast) && left.length === 1 && left[0].startsWith("another-book"), { toast, left });
  }
  const segs = await ev(() => window.__narrateTest.narrator.index.segments.map((s) => [s.text.length, s.isHeading, s.endsBlock, s.text]));
  const chapters = new Set(await ev(() => window.__narrateTest.narrator.index.segments.map((s) => s.chapterIndex))).size;
  results.book = { sentences: segs.length, chapters, audioMinutes: +(segs.reduce((a, s) => a + Math.max(0.4, s[0] * SECS_PER_CHAR), 0) / 60).toFixed(1) };
  console.log("book", results.book);
  // How long each sentence takes with its pause: read from the chunks as they're played (their decoded length is checked too).
  await ev(() => {
    window.__secs = {};
    setInterval(() => {
      for (const e of window.__narrateTest.narrator.session?.chunk?.entries ?? []) window.__secs[e.index] = e.next - e.start;
    }, 300);
  });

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
  const secsOf = await ev(() => window.__secs);
  const expected = (i) => secsOf[i] ?? NaN;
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

  {
    // From the first sentence: one short passage (a starter, or the regular one where it is short), then on in order.
    const m = (await made()).slice(0, 4);
    results.starter = m.map((x) => `${x.starter ? "starter" : "regular"} ${x.sentences[0]}–${x.sentences[x.sentences.length - 1]}`);
    const inOrder = m.every((x, j) => x.sentences[0] === (j ? m[j - 1].sentences[m[j - 1].sentences.length - 1] + 1 : 0));
    check("begins with a short passage and goes on without gaps or repeats", inOrder && m[0].sentences.length <= 2, results.starter);
    const several = (await made()).filter((x) => x.sentences.length > 1).length;
    check("several sentences are spoken in one pass, each with its own clip", several > 5 && (await made()).every((x) => x.passes === 1 && x.clips === x.sentences.length), `${several} of ${(await made()).length} passes`);
  }

  // The pauses in the audio that is really played, sentence by sentence, against the plan.
  const pauses = await ev(async () => {
    const n = window.__narrateTest.narrator;
    const { chunk, book } = n.session;
    const buf = await (await fetch(window.__narrateTest.audio.src)).arrayBuffer();
    const audio = await new OfflineAudioContext(1, 24000, 24000).decodeAudioData(buf);
    const d = audio.getChannelData(0);
    // Loud: any sample in the 4 ms around (a tone crosses zero all the time).
    const loud = (i) => {
      for (let k = Math.max(0, i - 48); k < Math.min(d.length, i + 48); k++) if (Math.abs(d[k]) > 0.02) return true;
      return false;
    };
    const out = [];
    for (let k = 0; k + 1 < chunk.entries.length; k++) {
      const a = chunk.entries[k];
      const b = chunk.entries[k + 1];
      // From the middle of sentence a's sound to the first sound of b.
      let first = Math.round((b.start + 0.12) * 24000);
      while (first > 0 && loud(first)) first--;
      while (first < d.length && !loud(first)) first++;
      let last = first - 1;
      while (last > 0 && !loud(last)) last--;
      // The voice's own pause stays when it is longer than the planned one: quiet edges of both clips, plus what MP3 adds.
      const [x, y] = [a, b].map((e) => n.session.clip(n.session.partsOf(e.index)[0]));
      const own = Math.round((x.timing.tail + y.timing.lead) / 24 + (x.seconds - x.timing.length / 24000) * 1000);
      const planned = book.pauseAfter(a.index);
      out.push({ i: a.index, heard: Math.round((first - last) / 24) + 4, planned, own, want: Math.max(planned, own) });
    }
    return out;
  });
  {
    const off = pauses.filter((p) => Math.abs(p.heard - p.want) > 30);
    const kinds = new Set(pauses.map((p) => (p.planned >= 900 ? "paragraph" : "sentence")));
    results.pauses = { count: pauses.length, worstMs: Math.max(...pauses.map((p) => Math.abs(p.heard - p.want))), sample: pauses.slice(0, 6) };
    check("pauses in the audio follow the plan (sentence and paragraph ends)", pauses.length > 5 && kinds.size === 2 && off.length === 0, results.pauses);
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
    await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "af_heart^af_jessica*0.35"));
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
    const voices = new Set((await made()).slice(-1).map((x) => x.voice));
    check("the blended voice “Heart, livelier” plays", voices.has(LIVELY), [...voices]);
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

  // ── Phase 7b2: a passage that can't be cut is spoken sentence by sentence; nothing is skipped ─
  for (const durations of ["wrong", "none"]) {
    await ev(() => window.__setCharging(false)); // only the player asks for audio now
    await sleep(2500);
    await ev((d) => window.__narrateTest.setFake({ durations: d }), durations);
    // A voice nothing was made for yet, and a sentence in the middle of a passage.
    await ev((v) => window.__narrateTest.settings.getState().setVoice("kokoro", v), durations === "wrong" ? "am_puck" : "am_fenrir");
    const n0 = (await made()).length;
    const from = 100;
    const tl = await logClock();
    await ev((i) => window.__narrateTest.narrator.seek(i, { autoplay: true }), from);
    const heardSoFar = async () => [...new Set((await logSince(tl)).filter((e) => e.e === "player" && e.status === "playing" && e.index >= from && e.index <= from + 9).map((e) => e.index))];
    await waitFor(async () => (await heardSoFar()).length === 10 && (await state()).index >= from + 9, 60000, `playing on with ${durations} durations`).catch(() => {});
    const m = (await made()).slice(n0).filter((x) => x.voice === (durations === "wrong" ? "am_puck" : "am_fenrir"));
    const heard = await heardSoFar();
    const several = m.filter((x) => x.sentences.length > 1);
    const passes = several.every((x) => x.passes === x.sentences.length + (durations === "wrong" ? 1 : 0));
    results[`apart_${durations}`] = { passages: m.length, several: several.length, reason: several[0]?.apart, heard };
    check(
      durations === "wrong" ? "a passage that can't be split is spoken sentence by sentence" : "a model without durations speaks sentence by sentence",
      several.length > 2 && several.every((x) => x.apart && x.clips === x.sentences.length) && passes && heard.length === 10,
      results[`apart_${durations}`],
    );
    await ev(() => window.__narrateTest.setFake({ durations: "ok" }));
  }
  await ev(() => window.__setCharging(true));
  await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "af_heart"));

  // ── Phase 7b3: jump into the middle of a passage that isn't there: starter, rest, regular ─
  {
    await ev(() => window.__setCharging(false));
    await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "bm_george"));
    await waitFor(async () => (await state()).status === "playing", 10000, "playing with another voice");
    const target = await ev(() => {
      const n = window.__narrateTest.narrator;
      const book = n.speechFor(n.index, "bm_george");
      for (let i = 60; i < book.length; i++) {
        const r = book.clips(i)?.[0];
        if (r && r.n === 1 && r.passage.sentences.length >= 4) return i;
      }
      return -1;
    });
    await sleep(3000);
    const n0 = (await made()).length;
    const tSeek = Date.now();
    await ev((i) => window.__narrateTest.narrator.seek(i), target);
    await waitFor(async () => {
      const s = await state();
      return s.index === target && s.status === "playing" && !s.paused && (await sessionMode()) === "playing";
    }, 10000, "seek into a passage");
    const seekMs = Date.now() - tSeek;
    await waitFor(async () => (await made()).slice(n0).filter((x) => x.voice === "bm_george" && !x.starter && x.sentences[0] > target).length >= 2, 15000, "regular passages after the starter");
    const m = (await made()).slice(n0).filter((x) => x.voice === "bm_george");
    const k = m.findIndex((x) => x.starter && x.sentences[0] === target);
    const after = m.slice(k);
    const inOrder = after.every((x, j) => j === 0 || x.sentences[0] === after[j - 1].sentences[after[j - 1].sentences.length - 1] + 1);
    const lastStarter = after.map((x) => x.starter).lastIndexOf(true);
    const starterKeys = after.filter((x) => x.starter).map((x) => x.key);
    const kept = (await storedKeys(`${bookId}|bm_george|`)).filter((x) => starterKeys.some((y) => x.includes(`|${y}.`)));
    const times = await ev((n) => window.__narrateTest.workerLog.filter((x) => x.type === "synth").slice(n).map((x) => Math.round(performance.timeOrigin + x.t)), n0);
    results.jump = { target, seekMs, workerMs: times.slice(0, 6).map((t) => t - tSeek), first: (await made()).slice(n0).slice(0, 3).map((x) => `${x.voice} ${x.starter} ${x.sentences}`), made: after.slice(0, 5).map((x) => `${x.starter ? "starter" : "regular"} ${x.sentences[0]}–${x.sentences[x.sentences.length - 1]}`), startersStored: kept.length };
    check("a jump into a passage: starter from that sentence, then the regular plan; starters aren't stored", k >= 0 && inOrder && lastStarter >= 0 && lastStarter <= 2 && after.slice(lastStarter + 1).length >= 2 && kept.length === 0, results.jump);
    // Skipping about near the jump finds what was just made.
    const n1 = (await made()).filter((x) => x.starter).length;
    await ev((i) => window.__narrateTest.narrator.seek(i), target); // (it has played on meanwhile)
    await waitFor(async () => (await state()).index === target && (await sessionMode()) === "playing", 5000, "the same place again");
    await ev(() => window.__narrateTest.narrator.next());
    await waitFor(async () => (await state()).index === target + 1 && (await sessionMode()) === "playing", 5000, "next sentence after a jump");
    await ev(() => window.__narrateTest.narrator.prev());
    await waitFor(async () => (await state()).index === target && (await sessionMode()) === "playing", 5000, "previous sentence after a jump");
    await sleep(800);
    check("next and previous after a jump make nothing new", (await made()).filter((x) => x.starter).length === n1, `${(await made()).filter((x) => x.starter).length - n1} new starters`);
    await ev(() => window.__setCharging(true));
    await ev(() => window.__narrateTest.settings.getState().setVoice("kokoro", "af_heart"));
    await waitFor(async () => (await sessionMode()) === "playing", 20000, "back to the first voice");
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
    const wanted = await wantedKeys(bookId, "af_heart");
    const have = new Set(await storedKeys(`${bookId}|af_heart|`));
    const missing = wanted.filter((k) => !have.has(k)).length;
    results.autosave = { job: j, idbClips: have.size, planned: wanted.length, missing, waitedMs: Date.now() - t1 };
    const autoEvents = (await diagEvents()).filter((e) => e.k.startsWith("autosave")).map((e) => e.k);
    check("auto-save stores every sentence of the plan in IndexedDB", missing === 0 && j.done === segs.length, { ...results.autosave, autoEvents });
    await page.click('button[aria-label="Offline narration"]');
    const text = await page.locator("[data-radix-popper-content-wrapper]").innerText();
    check("offline popover shows the book as saved", /Ready to listen offline/.test(text), text.split("\n")[0]);
    await page.keyboard.press("Escape");
  }

  // ── Phase 8b: nothing was made twice; a pronunciation fix remakes only what it touches ─
  {
    const counts = new Map();
    for (const x of await made()) counts.set(`${x.voice}|${x.key}`, (counts.get(`${x.voice}|${x.key}`) ?? 0) + 1);
    const twice = [...counts.values()].filter((n) => n > 1).length;
    results.passages = { made: counts.size, twice };
    check("no passage was made twice (player, seeks and saving share them)", counts.size > 100 && twice === 0, results.passages);

    const rare = segs.findIndex((s) => s[3].includes(RARE));
    const before = await wantedKeys(bookId, "af_heart");
    const n0 = (await made()).length;
    await ev((w) => window.__narrateTest.pronunciations.getState().save(w, "vick-er-idge house"), RARE);
    const after = await waitFor(() => wantedKeys(bookId, "af_heart"), 20000, "the book to be prepared again");
    const changed = after.filter((k) => !before.includes(k));
    await waitFor(async () => {
      const have = new Set(await storedKeys(`${bookId}|af_heart|`));
      const j = await job(bookId);
      return after.every((k) => have.has(k)) && have.size === new Set(after).size && !j.running;
    }, 60000, "the changed passages to be remade and the old ones removed");
    const redone = (await made()).slice(n0).filter((x) => x.voice === "af_heart" && !x.starter);
    results.fix = { sentence: rare, clipsChanged: changed.length, of: after.length, passagesRemade: redone.length, sentences: redone.flatMap((x) => x.sentences) };
    check("a pronunciation fix remakes only the passages it touches, and their old audio goes", rare > 0 && changed.length > 0 && changed.length <= 15 && results.fix.sentences.includes(rare) && results.fix.sentences.length === changed.length, results.fix);

    // The preview of an unsaved pronunciation: said with that sound, not stored.
    const n1 = (await made()).length;
    await ev((w) => window.__narrateTest.narrator.previewPronunciation(w, { word: w, say: "vick-ridge" }), RARE);
    await waitFor(async () => (await ev(() => window.__narrateTest.player.getState().aside)) === "idle", 10000, "the preview to end");
    await ev((w) => window.__narrateTest.narrator.previewPronunciation(w), RARE);
    await waitFor(async () => (await ev(() => window.__narrateTest.player.getState().aside)) === "idle", 10000, "the second preview to end");
    const previews = (await made()).slice(n1).filter((x) => x.sentences.length === 1);
    const asides = await storedKeys("aside|");
    check("previews speak the word both ways and store nothing", previews.length >= 2 && new Set(previews.map((x) => x.key)).size >= 2 && asides.length === 0, { made: previews.length, stored: asides.length });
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

  // ── Phase 11: the offline app with a British voice: its dictionary is kept only once it's needed ─
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); // service worker allowed
    await ctx.addInitScript(INIT);
    const p = await ctx.newPage();
    const cached = () =>
      p.evaluate(async () => {
        const out = [];
        for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) if (/lexicon-/.test(r.url)) out.push(`${name.startsWith("workbox-precache") ? "precache" : name}: ${r.url.replace(/^.*\/(lexicon-\w\w).*$/, "$1")}`);
        return out.sort();
      });
    await p.goto(BASE);
    await p.setInputFiles('input[type="file"]', pdf);
    await p.waitForFunction(() => /^#edit-/.test(location.hash), null, { timeout: 30000 });
    const id = (await p.evaluate(() => location.hash)).replace("#edit-", "");
    await p.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await p.waitForFunction(async () => (await caches.keys()).some((k) => k.startsWith("workbox-precache")), null, { timeout: 30000 });
    await sleep(2000);
    const atInstall = await cached();
    // Choose George, save the whole book.
    await p.evaluate((id) => {
      window.__narrateTest.settings.getState().setVoice("kokoro", "bm_george");
      window.__narrateTest.settings.getState().set({ backgroundSave: "always" });
      window.__narrateTest.setFake({ synthMs: 5 });
      location.hash = `#book-${id}`;
    }, id);
    await p.waitForSelector("[data-seg]");
    await p.click('button[aria-label="Offline narration"]');
    await p.getByRole("button", { name: /Save whole book|Continue saving/ }).click();
    await p.waitForFunction((id) => { const j = window.__narrateTest.offline.getState().jobs[id]; return j && j.voice === "bm_george" && j.done > 0 && j.done === j.total && !j.running; }, id, { timeout: 180000 });
    const afterSaving = await cached();
    // No connection, a fresh start: the book opens, counts as saved and plays, and the voice makes nothing.
    await ctx.setOffline(true);
    server.closeAllConnections();
    await p.reload();
    await p.waitForSelector("[data-seg]", { timeout: 20000 });
    await p.click('button[aria-label="Play"]');
    await p.waitForFunction(() => window.__narrateTest.player.getState().status === "playing" && window.__narrateTest.audio.currentTime > 1 && !window.__narrateTest.audio.loop, null, { timeout: 15000 }).catch(() => {});
    const played = await p.evaluate((id) => ({ status: window.__narrateTest.player.getState().status, ct: window.__narrateTest.audio.currentTime, loop: window.__narrateTest.audio.loop, made: window.__narrateTest.workerLog.filter((m) => m.type === "synth").length, job: window.__narrateTest.offline.getState().jobs[id] }), id);
    results.british = { atInstall, afterSaving, played };
    check("only the American dictionary is stored at install", atInstall.length === 1 && atInstall[0] === "precache: lexicon-us", atInstall);
    check("the British one is kept once a British voice is chosen", afterSaving.includes("narrate-dictionaries: lexicon-gb"), afterSaving);
    check("a book saved with a British voice opens and plays with no connection", played.status === "playing" && played.ct > 1 && !played.loop && played.made === 0, played);
    // The credits are part of the app.
    await p.click('button[aria-label="Settings"]');
    await p.getByRole("button", { name: "Show credits" }).click();
    await p.getByText("Full notices").click();
    const credits = await p.getByRole("dialog", { name: "Credits" }).innerText();
    check("Credits open offline, with Kokoro and CMUdict's notice", /Kokoro-82M/.test(credits) && /Redistributions in binary form must reproduce/.test(credits) && /misaki/.test(credits), `${credits.length} characters`);
    await p.screenshot({ path: path.join(OUT, "credits.png") });
    await ctx.close();
  }

  // ── Phase 12: a voice slower than the listener: after every wait, the sentence heard is lit, word by word ─
  {
    const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(INIT);
    const p = await ctx.newPage();
    await p.goto(BASE);
    await p.setInputFiles('input[type="file"]', pdf);
    await p.waitForFunction(() => /^#edit-/.test(location.hash), null, { timeout: 30000 });
    await p.evaluate(() => {
      window.__narrateTest.setFake({ synthMs: 7000 });
      window.__narrateTest.settings.getState().set({ rate: 2 });
      location.hash = location.hash.replace("#edit-", "#book-");
    });
    await p.waitForSelector("[data-seg]");
    await p.evaluate(() => {
      const t = window.__narrateTest;
      const seen = (window.__heard = { waits: 0, wrong: 0, samples: 0, words: {} });
      t.player.subscribe((s, prev) => {
        if (s.status === "loading" && prev.status === "playing") seen.waits++;
        if (s.word && s.word !== prev.word) (seen.words[s.index] ??= []).push(s.word[0]);
      });
      setInterval(() => {
        const h = t.narrator.session?.health();
        if (h?.mode !== "playing" || t.audio.currentTime < 0.3) return;
        seen.samples++;
        seen.words[h.segment] ??= [];
        const lit = document.querySelector('[data-active="true"]')?.getAttribute("data-seg");
        if (t.player.getState().index !== h.segment || Number(lit) !== h.segment) seen.wrong++;
      }, 50);
    });
    await p.click('button[aria-label="Play"]');
    await sleep(60_000);
    const heard = await p.evaluate(() => window.__heard);
    const order = Object.keys(heard.words).map(Number).sort((a, b) => a - b).slice(0, -1); // the last may have just begun
    const dark = order.filter((i) => !heard.words[i].length);
    results.slowVoice = { waits: heard.waits, samples: heard.samples, wrong: heard.wrong, sentences: order.length, dark };
    check("a slow voice does make the listener wait (or this phase proves nothing)", heard.waits >= 2, heard.waits);
    check("after a wait, the sentence heard is the one lit", heard.samples > 100 && heard.wrong <= 1, `${heard.wrong} of ${heard.samples} samples off`);
    check("after a wait, its words are followed too", order.length >= 4 && dark.length === 0, results.slowVoice);
    await ctx.close();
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
