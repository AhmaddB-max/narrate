// Contract test for the web side of the iPhone app (no Xcode, no iPhone needed).
//
//   npm run test:ios-web     (builds dist-ios/, then runs this)
//
// Serves the iPhone app's web bundle (dist-ios/) in headless Chromium and
// pretends to be the native side: it makes the page believe it runs inside
// Capacitor on iOS and answers the NarrateAudio plugin's calls with a small
// JavaScript stand-in that behaves like native/narrate-audio (plays sentence
// after sentence on its own clock, reports state/progress/model/offline
// events, keeps its own saved place). It checks that the page drives the
// native narrator correctly and mirrors what it reports: the book handed over,
// play/pause/seek/speed/voice commands, highlighting, lock-screen-style
// commands that start on the native side, the first-launch model download,
// offline saving, switching voices engines, reopening at the native side's
// newer place, and "Copy diagnostics" including the native log. Energy: the
// "Save the whole book in the background" setting reaches the native side,
// saving that waits for the charger is shown and can be started anyway, and
// the word highlight does no per-frame work.
//
// What it can't check: anything in Swift. That needs Xcode and an iPhone.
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

const DIST = path.resolve("dist-ios");
const OUT = path.resolve("test-results");
mkdirSync(OUT, { recursive: true });
if (!existsSync(path.join(DIST, "index.html"))) throw new Error("Build dist-ios first (npm run test:ios-web does).");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const failures = [];
function check(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  if (!ok) failures.push(name);
}
async function waitFor(fn, timeout, what) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// ── Static server ───────────────────────────────────────────────────────────
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".gz": "application/gzip", ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf" };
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
  const doc = await PDFDocument.create();
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const words = "the keeper watched a quiet harbor where boats came home each evening with salt on their sails".split(" ");
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const sentence = () => {
    const w = Array.from({ length: 6 + Math.floor(rnd() * 10) }, () => words[Math.floor(rnd() * words.length)]);
    w[0] = w[0][0].toUpperCase() + w[0].slice(1);
    return w.join(" ") + ".";
  };
  for (let c = 1; c <= 2; c++) {
    const page = doc.addPage([612, 792]);
    let y = 730;
    page.drawText(`Chapter ${c}`, { x: 72, y, size: 22, font: bold });
    y -= 40;
    for (let p = 0; p < 8; p++) {
      const para = Array.from({ length: 3 }, sentence).join(" ");
      let cur = "";
      for (const w of para.split(" ")) {
        const next = cur ? `${cur} ${w}` : w;
        if (body.widthOfTextAtSize(next, 12) > 468) {
          page.drawText(cur, { x: 72, y, size: 12, font: body });
          y -= 16;
          cur = w;
        } else cur = next;
      }
      page.drawText(cur, { x: 72, y, size: 12, font: body });
      y -= 28;
    }
  }
  const file = path.join(OUT, "native-test-book.pdf");
  writeFileSync(file, await doc.save());
  return file;
}

// ── The stand-in for native/narrate-audio (installed before the app loads) ──
const MOCK = `
(() => {
  // Make @capacitor/core see an iOS native shell.
  window.webkit = { messageHandlers: { bridge: { postMessage() {} } } };
  const KEY = "__nativeMock";
  const saved = JSON.parse(sessionStorage.getItem(KEY) || "{}");
  const M = (window.__native = {
    calls: [],
    listeners: {},
    book: null,
    state: "idle",
    index: 0,
    rate: 1,
    voice: "af_heart",
    // The native process outlives page reloads: a loaded model stays loaded.
    model: saved.model || { status: "idle", progress: 0, routing: "automatic" },
    places: saved.places || {},
    autosavePaused: saved.autosavePaused || {},
    done: 0,
    silent: false,
    failModel: false,
    timer: null,
    pos: 0,
    spoken: [],
    continuePlaying: saved.continuePlaying || null,
    // Energy: the page's setting, and whether the "iPhone" is charging.
    policy: null,
    charging: true,
    forced: {},
  });
  const persist = () =>
    sessionStorage.setItem(KEY, JSON.stringify({ places: M.places, autosavePaused: M.autosavePaused, continuePlaying: M.continuePlaying, model: M.model.status === "ready" ? M.model : undefined }));
  const emit = (name, data) => { if (!M.silent || name !== "progress") for (const cb of M.listeners[name] || []) cb(data); };
  const snap = () => ({ bookId: M.book ? M.book.bookId : null, state: M.state, index: M.index, voice: M.voice, model: { ...M.model } });
  const setState = (s, extra = {}) => { M.state = s; if (!M.silent) emit("state", { bookId: M.book ? M.book.bookId : null, state: s, index: M.index, ...extra }); };
  const offline = () => {
    const b = M.book; if (!b) return null;
    const total = new Set(b.texts).size;
    const paused = !!M.autosavePaused[b.bookId];
    const forced = !!M.forced[b.bookId];
    const held = paused || M.done >= total ? null : !forced && M.policy === "never" ? "setting" : !forced && M.policy === "charging" && !M.charging ? "charger" : null;
    return { bookId: b.bookId, done: Math.min(M.done, total), total, running: !paused && !held && M.done < total && M.model.status === "ready", paused, voice: M.voice, ...(held ? { held } : {}) };
  };
  const loadModel = () => {
    if (M.model.status === "downloading" || M.model.status === "warming" || M.model.status === "ready") return;
    let p = 0;
    M.model = { ...M.model, status: "downloading", progress: 0, error: undefined };
    emit("model", { ...M.model });
    const t = setInterval(() => {
      p += 0.25;
      if (M.failModel) {
        clearInterval(t);
        M.model = { ...M.model, status: "error", error: "The narrator voice couldn't be downloaded." };
        emit("model", { ...M.model });
        if (M.state === "loading") setState("error", { error: M.model.error });
        return;
      }
      if (p < 1) { M.model = { ...M.model, progress: p }; emit("model", { ...M.model }); return; }
      clearInterval(t);
      M.model = { ...M.model, status: "warming", progress: 1 }; emit("model", { ...M.model });
      setTimeout(() => {
        M.model = { ...M.model, status: "ready", speed: 12.5 }; emit("model", { ...M.model }); persist();
        if (M.state === "loading") startClock();
      }, 150);
    }, 120);
  };
  const dur = (i) => Math.max(0.3, M.book.texts[i].length * 0.012);
  const savePlace = () => { if (M.book) { M.places[M.book.bookId] = { i: M.index, t: Date.now() }; persist(); } };
  const stopClock = () => { clearInterval(M.timer); M.timer = null; };
  const startClock = () => {
    stopClock();
    setState("playing");
    const tick = 0.1;
    M.timer = setInterval(() => {
      M.pos += tick * M.rate;
      const d = dur(M.index);
      const pause = (M.book.pausesMs[M.index] || 0) / 1000;
      if (M.pos >= d + pause) {
        M.pos = 0;
        if (M.index >= M.book.texts.length - 1) { stopClock(); setState("ended"); savePlace(); return; }
        M.index++;
        savePlace();
        emit("progress", { bookId: M.book.bookId, index: M.index, position: 0, duration: dur(M.index) });
      } else {
        emit("progress", { bookId: M.book.bookId, index: M.index, position: Math.min(M.pos, d), duration: d });
      }
      // Auto-save a few sentences per tick while the model is ready.
      { const o = offline(); if (o && o.running) { M.done += 2; emit("offline", offline()); } }
      M.continuePlaying = { bookId: M.book.bookId }; persist();
    }, tick * 1000);
  };
  const play = (index) => {
    if (!M.book) return snap();
    if (typeof index === "number" && index !== M.index) { M.index = index; M.pos = 0; }
    if (M.state === "ended") { M.index = 0; M.pos = 0; }
    if (M.model.status !== "ready") { setState("loading"); loadModel(); return snap(); }
    startClock();
    return snap();
  };
  const pause = () => { stopClock(); M.continuePlaying = null; persist(); savePlace(); setState("paused"); return snap(); };
  const H = {
    loadBook(o) {
      if (M.book && M.book.bookId === o.bookId && M.book.texts.join("|") === o.texts.join("|")) return snap();
      stopClock();
      M.book = o; M.voice = o.voice; M.rate = o.rate; M.pos = 0; M.done = 0;
      const p = M.places[o.bookId];
      M.index = p && p.t > o.startUpdatedAt ? p.i : o.startIndex;
      M.state = "idle";
      if (M.continuePlaying && M.continuePlaying.bookId === o.bookId && M.model.status === "ready") startClock();
      setTimeout(() => { const off = offline(); if (off) emit("offline", off); }, 0);
      return snap();
    },
    unloadBook() { stopClock(); M.continuePlaying = null; persist(); savePlace(); M.book = null; M.state = "idle"; return {}; },
    play: (o) => play(o.index),
    pause: () => pause(),
    seek(o) { M.index = o.index; M.pos = 0; savePlace(); emit("progress", { bookId: M.book.bookId, index: M.index, position: 0, duration: 0 }); if (o.play) return play(); stopClock(); setState("paused"); return snap(); },
    setRate(o) { M.rate = o.rate; return {}; },
    setVolume() { return {}; },
    setVoice(o) { M.voice = o.voice; M.done = 0; return {}; },
    setRouting(o) { M.model = { ...M.model, routing: o.mode === "cpu" ? "processor" : "automatic" }; return {}; },
    prepareModel() { loadModel(); return { ...M.model }; },
    modelStatus() { return { ...M.model }; },
    saveBookOffline(o) { delete M.autosavePaused[o.bookId]; if (o.force) M.forced[o.bookId] = true; persist(); const off = offline(); if (off) emit("offline", off); return off || { bookId: o.bookId, done: 0, total: 0, running: false, paused: false, voice: M.voice }; },
    stopSaving(o) { M.autosavePaused[o.bookId] = true; persist(); const off = offline(); if (off) emit("offline", off); return off || { bookId: o.bookId, done: 0, total: 0, running: false, paused: true, voice: M.voice }; },
    offlineProgress(o) { return offline() || { bookId: o.bookId, done: 0, total: 0, running: false, paused: !!M.autosavePaused[o.bookId], voice: M.voice }; },
    deleteBook() { return {}; },
    speak(o) { M.spoken.push(o.text); return new Promise((r) => setTimeout(() => r({ completed: true }), 150)); },
    stopSpeaking() { return {}; },
    getState() { return snap(); },
    setLexicon(o) { M.lexicon = o.entries; return {}; },
    setPowerPolicy(o) { M.policy = o.backgroundSave; const off = offline(); if (off) emit("offline", off); return {}; },
    // Kokoro-style durations for the sentence (one token per letter, spaces between words), like the native side stores.
    wordTimings(o) {
      if (!M.book || M.book.bookId !== o.bookId || !M.book.texts[o.index]) return { timing: null };
      const text = M.book.texts[o.index];
      const ids = [0];
      for (const ch of text) ids.push(/\\s/.test(ch) ? 16 : /[,.;:!?]/.test(ch) ? 3 : 43 + (ch.toLowerCase().charCodeAt(0) % 26));
      ids.push(0);
      const d = dur(o.index);
      const per = Math.max(1, Math.round((d * 40) / ids.length));
      return { timing: { v: 1, sr: 24000, parts: [{ at: 0, spf: (d * 24000) / (per * ids.length), ids, dur: ids.map(() => per) }] } };
    },
    diagnostics() { return { text: "Native app\\n  (stand-in used by the contract test)\\n\\nNative events (last 1, oldest first)\\n  test  app-start" }; },
    removeListener() { return {}; },
    removeAllListeners() { M.listeners = {}; return {}; },
  };
  // Lock-screen style commands that start on the native side.
  M.remotePause = () => pause();
  M.remotePlay = () => play();
  // The charger is plugged in or out (natively this comes from UIDevice battery notifications).
  M.setCharging = (c) => { M.charging = c; const off = offline(); if (off) emit("offline", off); };
  const methods = Object.keys(H).map((name) => ({ name, rtype: "promise" }));
  methods.push({ name: "addListener", rtype: "callback" });
  window.Capacitor = {
    PluginHeaders: [{ name: "NarrateAudio", methods }],
    nativePromise(plugin, method, options) {
      M.calls.push({ method, options: options || {}, t: Date.now() });
      try { return Promise.resolve(H[method](options || {})); } catch (e) { return Promise.reject(e); }
    },
    nativeCallback(plugin, method, options, callback) {
      M.calls.push({ method, options: options || {}, t: Date.now() });
      if (method === "addListener") { (M.listeners[options.eventName] ||= []).push(callback); return "cb" + Math.random(); }
      return "";
    },
  };
})();
`;

const browser = await chromium.launch();
const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE.replace(/\/$/, "") });
await context.addInitScript(MOCK);
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && pageErrors.push(m.text()));
const missing = new Set();
page.on("response", (r) => r.status() === 404 && missing.add(new URL(r.url()).pathname));
const ev = (fn, arg) => page.evaluate(fn, arg);
const calls = (method) => ev((m) => window.__native.calls.filter((c) => !m || c.method === m), method);
const native = () => ev(() => ({ state: window.__native.state, index: window.__native.index, rate: window.__native.rate, voice: window.__native.voice, model: window.__native.model.status }));
const ui = () =>
  ev(() => {
    const active = document.querySelector('[data-active="true"]');
    const play = document.querySelector('button[aria-label="Play"], button[aria-label="Pause"], button[aria-label="Listen again from the start"]');
    return {
      activeSeg: active ? Number(active.getAttribute("data-seg")) : null,
      button: play?.getAttribute("aria-label") ?? null,
      word: Boolean(CSS.highlights?.has("narrate-word")),
    };
  });
const savedPosition = (id) => ev((id) => JSON.parse(localStorage.getItem("narrate-progress") ?? "{}").state?.progress?.[id]?.position ?? null, id);

try {
  // ── Launch: detected as the app, model download starts by itself ─────────
  await page.goto(BASE);
  await page.waitForSelector('input[type="file"]', { state: "attached" });
  const platform = await ev(() => window.Capacitor.getPlatform());
  check("runs as the iOS app (Capacitor native platform)", platform === "ios", platform);
  await waitFor(async () => (await calls("prepareModel")).length > 0, 5000, "prepareModel on launch");
  check("starts the one-time model download on first launch", true, (await calls("setRouting")).map((c) => c.options.mode));
  await waitFor(async () => (await native()).model === "ready", 5000, "mock model ready");
  await waitFor(async () => (await calls("setPowerPolicy")).length > 0, 5000, "setPowerPolicy on launch");
  check("tells the native side to save whole books only while charging (default)", (await calls("setPowerPolicy"))[0].options.backgroundSave === "charging", (await calls("setPowerPolicy"))[0].options);

  // ── Import and open a book: handed to the native side ─────────────────────
  await page.setInputFiles('input[type="file"]', await makePdf());
  await waitFor(async () => /^#edit-/.test(await ev(() => location.hash)), 30000, "import");
  const bookId = (await ev(() => location.hash)).replace("#edit-", "");
  await ev((id) => (location.hash = `#book-${id}`), bookId);
  await page.waitForSelector("[data-seg]");
  const segCount = await ev(() => document.querySelectorAll("[data-seg]").length);
  await waitFor(async () => (await calls("loadBook")).length > 0, 5000, "loadBook");
  const load = (await calls("loadBook"))[0].options;
  check(
    "opening a book sends the whole book to the native side",
    load.bookId === bookId && load.texts.length === segCount && load.pausesMs.length === segCount && load.chapters.length === segCount && load.chapterTitles.length >= 1,
    { sentences: load.texts.length, onPage: segCount, pauses: load.pausesMs.filter((p) => p > 0).length, voice: load.voice, rate: load.rate },
  );
  check("paragraph ends carry pauses (for the native player and its paragraph buttons)", load.pausesMs.includes(320), { distinct: [...new Set(load.pausesMs)], chapterTitles: load.chapterTitles });

  // ── Play: the native side plays, the page follows ──────────────────────────
  await page.click('button[aria-label="Play"]');
  await waitFor(async () => (await ui()).button === "Pause", 5000, "playing");
  const playCall = (await calls("play")).at(-1);
  check("Play asks the native side to play from the current sentence", playCall?.options.index === 0, playCall?.options);
  await waitFor(async () => (await native()).index >= 4, 15000, "native advancing");
  let mismatches = 0;
  let words = 0;
  const raf0 = await ev(() => {
    window.__raf = 0;
    const real = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => { window.__raf++; return real(cb); };
    return performance.now();
  });
  for (let k = 0; k < 20; k++) {
    const [n, u] = [await native(), await ui()];
    if (u.activeSeg !== n.index && u.activeSeg !== n.index - 1) mismatches++;
    if (u.word) words++;
    await sleep(150);
  }
  check("highlight follows the native player's sentence", mismatches === 0, `${mismatches} of 20 samples off`);
  check("word highlight follows the native position", words > 5, `${words} of 20 samples with a word`);
  const rafPerSec = await ev((t) => +((window.__raf / (performance.now() - t)) * 1000).toFixed(2), raf0);
  check("no per-frame loop for the word highlight (animation frames per second)", rafPerSec < 5, `${rafPerSec}/s`);
  const atPlay = (await native()).index;
  await sleep(600);
  const saved = await savedPosition(bookId);
  check("reading position is saved from native progress", saved !== null && saved.segment >= atPlay - 1, { saved, native: atPlay });

  // ── Speed, next sentence, pause ───────────────────────────────────────────
  await page.locator("body").press("]");
  await waitFor(async () => (await calls("setRate")).length > 0, 3000, "setRate");
  const rateCall = (await calls("setRate")).at(-1).options.rate;
  const playsAfterRate = (await calls("play")).length;
  check("speed changes go to the native player without restarting it", rateCall > 1 && playsAfterRate === 1, { rate: rateCall, plays: playsAfterRate });
  const before = (await native()).index;
  await page.click('button[aria-label="Next sentence"]');
  await waitFor(async () => (await calls("play")).length > 1 || (await calls("seek")).length > 0, 3000, "skip");
  await sleep(300);
  const after = (await native()).index;
  check("next sentence moves the native player", after >= before + 1, { before, after });
  await page.click('button[aria-label="Pause"]');
  await waitFor(async () => (await native()).state === "paused", 3000, "native paused");
  await waitFor(async () => (await ui()).button === "Play", 3000, "page shows paused");
  check("Pause pauses the native player and the page shows it", true);

  // ── Commands that start on the native side (lock screen, headphones) ──────
  await ev(() => window.__native.remotePlay());
  await waitFor(async () => (await ui()).button === "Pause", 3000, "page follows remote play");
  await ev(() => window.__native.remotePause());
  await waitFor(async () => (await ui()).button === "Play", 3000, "page follows remote pause");
  check("lock-screen play and pause are mirrored on the page", true);

  // ── Click a sentence while paused: seek without playing ───────────────────
  await page.click('[data-seg="12"]');
  await sleep(500);
  const seekCall = (await calls("seek")).at(-1)?.options;
  const tapState = await native();
  check("tapping a sentence while paused moves the native player there without playing", seekCall?.index === 12 && seekCall?.play === false && tapState.state === "paused", { seekCall, tapState });

  // ── Settings: native narrator shown, voice change, engine routing ─────────
  await page.click('button[aria-label="Settings"]');
  await page.getByText("Ready and stored on this device").waitFor({ timeout: 5000 });
  const neural = await page.getByText("Running on the Neural Engine").count();
  const runsOn = await page.getByRole("combobox", { name: "Voice runs on" }).innerText();
  check("Settings → Voice shows the native narrator, ready, on the Neural Engine", neural > 0 && /Neural Engine/.test(runsOn), runsOn);
  const loadsBefore = (await calls("loadBook")).length;
  await page.getByRole("combobox", { name: "Voice", exact: true }).click();
  await page.getByRole("option", { name: /Emma/ }).click();
  await waitFor(async () => (await calls("setVoice")).length > 0, 3000, "setVoice");
  check("choosing another voice tells the native side (no reload of the book)", (await calls("setVoice")).at(-1).options.voice === "bf_emma" && (await calls("loadBook")).length === loadsBefore, (await calls("setVoice")).at(-1).options);
  await page.getByRole("combobox", { name: "Voice runs on" }).click();
  await page.getByRole("option", { name: /Processor only/ }).click();
  await waitFor(async () => (await calls("setRouting")).some((c) => c.options.mode === "cpu"), 3000, "setRouting cpu");
  check("“Processor only” switches the native model's routing", true);
  await page.getByRole("combobox", { name: "Voice runs on" }).click();
  await page.getByRole("option", { name: /Automatic/ }).click();
  await page.getByRole("combobox", { name: "Save the whole book in the background" }).click();
  await page.getByRole("option", { name: "Always" }).click();
  await waitFor(async () => (await calls("setPowerPolicy")).some((c) => c.options.backgroundSave === "always"), 3000, "setPowerPolicy always");
  check("changing “Save the whole book in the background” reaches the native side", true, (await calls("setPowerPolicy")).map((c) => c.options.backgroundSave));
  await page.getByRole("combobox", { name: "Save the whole book in the background" }).click();
  await page.getByRole("option", { name: "Only while charging" }).click();
  await waitFor(async () => (await calls("setPowerPolicy")).at(-1).options.backgroundSave === "charging", 3000, "setPowerPolicy charging");

  // ── Copy diagnostics includes the native log ──────────────────────────────
  await page.getByRole("button", { name: "Copy diagnostics" }).click();
  await sleep(600);
  const clip = await ev(() => navigator.clipboard.readText());
  check("Copy diagnostics includes the native section and native events", clip.includes("Native app") && clip.includes("native-state"), `${clip.length} chars`);

  // ── Switching to device voices takes the book back from native ─────────────
  await page.getByRole("radio", { name: /Device voices/ }).click();
  await waitFor(async () => (await calls("unloadBook")).length > 0, 3000, "unloadBook");
  check("choosing device voices hands the book back (native unloads it)", (await native()).state === "idle");
  await page.getByRole("radio", { name: /Natural narrator/ }).click();
  await waitFor(async () => (await calls("loadBook")).length > loadsBefore, 3000, "loadBook again");
  check("choosing the natural narrator again hands the book back to native", true);
  await page.keyboard.press("Escape");

  // ── Offline popover shows and controls native saving ──────────────────────
  await page.click('button[aria-label="Play"]');
  await waitFor(async () => (await native()).state === "playing", 5000, "playing again");
  await sleep(800);
  await page.click('button[aria-label="Offline narration"]');
  const pausing = page.getByRole("button", { name: "Pause saving" });
  const showsSaving = await pausing.isVisible().catch(() => false);
  if (showsSaving) await pausing.click();
  await waitFor(async () => (await calls("stopSaving")).length > 0, 3000, "stopSaving");
  await page.getByRole("button", { name: "Continue saving" }).waitFor({ timeout: 3000 });
  await page.getByRole("button", { name: "Continue saving" }).click();
  await waitFor(async () => (await calls("saveBookOffline")).length > 0, 3000, "saveBookOffline");
  check("offline popover shows native saving and pauses/continues it", showsSaving, { stop: (await calls("stopSaving")).length, save: (await calls("saveBookOffline")).length });
  await page.keyboard.press("Escape");

  // ── Unplugged: saving waits for the charger; "Save now anyway" overrides it ─
  await ev(() => window.__native.setCharging(false));
  await sleep(300);
  await page.click('button[aria-label="Offline narration"]');
  const waitingText = await page.locator("[data-radix-popper-content-wrapper]").filter({ hasText: "Saving is waiting" }).innerText();
  const doneBefore = await ev(() => window.__native.done);
  await sleep(1000);
  const doneWhileHeld = (await ev(() => window.__native.done)) - doneBefore;
  check(
    "unplugged: the popover says saving waits for charging (and nothing is saved)",
    /only while your iPhone is charging/.test(waitingText) && doneWhileHeld === 0,
    { text: waitingText.split("\n").filter(Boolean).slice(0, 2).join(" / "), doneWhileHeld },
  );
  await page.getByRole("button", { name: "Save now anyway" }).click();
  await waitFor(async () => (await calls("saveBookOffline")).some((c) => c.options.force === true), 3000, "saveBookOffline force");
  await waitFor(async () => (await ev(() => window.__native.done)) > doneBefore, 3000, "saving again after Save now anyway");
  check("“Save now anyway” saves without the charger", true, (await calls("saveBookOffline")).at(-1).options);
  await page.keyboard.press("Escape");
  await ev(() => window.__native.setCharging(true));

  // ── Reopen: the native side kept playing while the page was away ──────────
  // Like the app going to the background: the page is hidden (and saves its place),
  // stops hearing from the native side, which keeps playing; then iOS discards the
  // page's process (so it can't save again) and the page is loaded afresh.
  await ev(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.__native.silent = true;
  });
  await sleep(1500);
  const nativeAhead = (await native()).index;
  const pageSaved = (await savedPosition(bookId))?.segment;
  await ev(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (this === window.localStorage) return;
      return set.call(this, k, v);
    };
  });
  await page.reload();
  await page.waitForSelector("[data-seg]");
  await sleep(1200);
  const reopened = await ui();
  check(
    "after a reload the page takes the native side's newer place and shows it still playing",
    reopened.activeSeg !== null && reopened.activeSeg >= nativeAhead && reopened.button === "Pause",
    { pageHadSaved: pageSaved, nativeWasAt: nativeAhead, pageNowAt: reopened.activeSeg, button: reopened.button },
  );

  // ── A model that can't load: falls back like the web version ──────────────
  await page.click('button[aria-label="Pause"]');
  await ev(() => {
    window.__native.failModel = true;
    window.__native.model = { status: "idle", progress: 0, routing: "automatic" };
  });
  await page.click('button[aria-label="Play"]');
  const fellBack = await waitFor(async () => (await page.getByText("Using your device's voice for now").count()) > 0, 6000, "fallback toast").catch(() => false);
  check("if the native model can't load, narration falls back to the device voice", Boolean(fellBack));

  check("no page errors", pageErrors.length === 0, pageErrors.slice(0, 3));
  // The app asks for /api/config to detect a server; in the app (as on GitHub Pages) there is none.
  check("only expected missing files", [...missing].every((p) => p === "/api/config"), [...missing]);
} catch (e) {
  check("test ran to the end", false, String(e?.stack ?? e));
} finally {
  await browser.close();
  server.close();
}
console.log(failures.length ? `\n${failures.length} FAILED` : "\nALL PASSED");
process.exit(failures.length ? 1 : 0);
