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
// the word highlight does no per-frame work. Prepare on the Mac, send to the
// iPhone: on a "Mac" (the app reports isiOSAppOnMac) the library and the offline
// popover offer "Prepare whole book now" (progress, time left, pause) and "Send
// to iPhone" (the book file is written with the stored book, place, bookmarks
// and pronunciations, then shared); on an "iPhone" "Import book" (and a file
// arriving by AirDrop) adds the book, marked ready offline, its sentences keyed
// exactly as on the Mac; a file the app can't use is refused with its message.
// Passages: the page works out how the book is spoken and sends it section by section, the
// listener's part first; the stand-in makes a short starter after a jump and then whole
// passages, plays what it has while the page is asleep, asks for what's missing when it wakes,
// and remakes only what a pronunciation fix changes.
//
// What it can't check: anything in Swift. scripts/test-native-logic.mjs checks the app's Swift
// copy of the passage logic; the rest needs Xcode and an iPhone.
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

// Kokoro's numbers for sounds, so the stand-in's word timings are like the real ones.
const { encodePhonemes } = await import("../lib/tts/timing.ts");
const SOUNDS = Object.fromEntries([...";:,.!?—…\"()“” ʣʤʥʦʧʨᵝꭧAIOQSTWYᵊabcdefhijklmnopqrstuvwxyzɑɐɒæβɔɕçɖðəɚɛɜɟɡɥɨɪʝɯɰŋɳɲɴøɸθœɹɾɻʁɽʂʃʈʊʋʌɣɤχʎʒʔˈˌːʰʲᵻ"].map((c) => [c, encodePhonemes(c)[0]]).filter(([, id]) => id !== undefined));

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
  // Three chapters with titles of their own (the reader shows one at a time).
  for (let c = 1; c <= 3; c++) {
    const page = doc.addPage([612, 792]);
    let y = 730;
    page.drawText(`Chapter ${["One", "Two", "Three"][c - 1]}`, { x: 72, y, size: 22, font: bold });
    y -= 40;
    for (let p = 0; p < 8; p++) {
      // One word that occurs once in the book, for the pronunciation fix.
      const para = (c === 1 && p === 5 ? "Nobody at the vicarage slept that night. " : "") + Array.from({ length: 3 }, sentence).join(" ");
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
  const SOUNDS = ${JSON.stringify(SOUNDS)};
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
    // How the book is spoken, as far as the page has sent it, and what is stored: "<book>|<voice>" → …
    plan: null,
    sections: [],
    refs: [],
    plans: saved.plans || {},
    stored: Object.fromEntries(Object.entries(saved.stored || {}).map(([k, v]) => [k, new Set(v)])),
    memory: new Set(),
    /** Everything the voice was asked for: { kind: "starter" | "regular", key, at, n } */
    made: [],
    /** The page is suspended: its calls wait, and it hears nothing. */
    asleep: false,
    holdAfter: Infinity,
    held: [],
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
    // Prepare on the Mac / import on the iPhone.
    onMac: !!window.__mockOnMac,
    preparing: {},
    prepTimer: null,
    exports: [],
    shared: [],
    pending: [],
    finished: [],
    imported: {},
  });
  const persist = () =>
    sessionStorage.setItem(KEY, JSON.stringify({ places: M.places, autosavePaused: M.autosavePaused, continuePlaying: M.continuePlaying, plans: M.plans, stored: Object.fromEntries(Object.entries(M.stored).map(([k, v]) => [k, [...v]])), model: M.model.status === "ready" ? M.model : undefined }));
  const emit = (name, data) => { if (!M.silent || name !== "progress") for (const cb of M.listeners[name] || []) cb(data); };
  const snap = () => ({ bookId: M.book ? M.book.bookId : null, state: M.state, index: M.index, voice: M.voice, model: { ...M.model } });
  const setState = (s, extra = {}) => { M.state = s; if (!M.silent) emit("state", { bookId: M.book ? M.book.bookId : null, state: s, index: M.index, ...extra }); };
  // ── Passages ──
  const shelf = () => (M.stored[M.book.bookId + "|" + M.voice] ||= new Set());
  const known = (i) => !!M.refs[i];
  const ready = (i) => known(i) && M.refs[i].every((x) => shelf().has(x.key) || M.memory.has(x.key));
  const stored = (i) => known(i) && M.refs[i].every((x) => shelf().has(x.key));
  const missing = () => {
    const here = Math.max(0, M.plan.sectionStarts.findLastIndex((x) => x <= M.index));
    return M.plan.sectionStarts.map((_, k) => (k + here) % M.plan.sectionStarts.length).filter((k) => !M.sections[k]);
  };
  const addSection = (json) => {
    const x = JSON.parse(json);
    const k = M.plan.sectionStarts.indexOf(x.from);
    if (k < 0 || x.pauses.length !== x.to - x.from) throw new Error("a section that doesn't fit");
    if (M.sections[k]) {
      if (JSON.stringify(M.sections[k].passages) === JSON.stringify(x.passages)) return;
      M.outdated = (M.outdated || 0) + 1;
      M.sections = []; M.refs = [];
    }
    M.sections[k] = x;
    for (let i = x.from; i < x.to; i++) M.refs[i] = [];
    for (const p of x.passages) p.sentences.forEach((s, n) => M.refs[s[0]].push({ key: p.key + "." + n, p, n }));
    M.plans[M.book.bookId + "|" + M.voice] = { key: M.plan.key, sections: M.sections };
  };
  /** The plan is complete: clips it doesn't use go. */
  const tidy = () => {
    if (missing().length) return;
    const used = new Set(M.refs.flat().map((x) => x.key));
    for (const k of [...shelf()]) if (!used.has(k)) shelf().delete(k);
  };
  const openPlan = (plan) => {
    M.plan = plan; M.voice = plan.voice; M.sections = []; M.refs = []; M.memory.clear();
    const old = M.plans[M.book.bookId + "|" + M.voice];
    if (old && old.key === plan.key) for (const x of old.sections) if (x) addSection(JSON.stringify(x));
    for (const x of plan.sections || []) addSection(x);
  };
  const regular = (p) => { p.sentences.forEach((_, n) => { shelf().add(p.key + "." + n); M.memory.delete(p.key + "." + n); }); M.made.push({ kind: "regular", key: p.key, at: p.sentences[0][0], n: p.sentences.length }); };
  /** Make what sentence i needs. quick: nothing can be heard yet. */
  const make = (i, quick) => {
    const x = M.refs[i].find((x) => !shelf().has(x.key) && !M.memory.has(x.key));
    if (!x) return;
    if (x.n === 0 && (!quick || x.p.seconds <= M.plan.pace.first * 1.5)) return regular(x.p);
    const tokens = (s) => s[4] - s[3];
    let to = x.p.sentences.length;
    if (quick) {
      to = x.n + 1;
      let t = tokens(x.p.sentences[x.n]);
      while (to < x.p.sentences.length && M.plan.pace.fixed + M.plan.pace.perToken * (t + 1 + tokens(x.p.sentences[to])) <= M.plan.pace.first) t += 1 + tokens(x.p.sentences[to++]);
    }
    for (let n = x.n; n < to; n++) M.memory.add(x.p.key + "." + n);
    M.made.push({ kind: "starter", key: x.p.key, at: x.p.sentences[x.n][0], n: to - x.n });
  };
  const nextToSave = () => {
    const n = M.book.texts.length;
    for (let k = 0; k < n; k++) { const i = (M.index + k) % n; if (known(i) && !stored(i)) return M.refs[i].find((x) => !shelf().has(x.key)).p; }
    return null;
  };
  Object.defineProperty(M, "done", { get() { return M.book ? M.book.texts.reduce((t, _, i) => t + (stored(i) ? 1 : 0), 0) : 0; } });
  const ask = () => { if (M.book && !M.silent && missing().length) emit("needSections", { bookId: M.book.bookId, planKey: M.plan.key, missing: missing() }); };
  const planReply = () => ({ ...snap(), planKey: M.plan.key, missing: missing() });

  const offline = () => {
    const b = M.book; if (!b) return null;
    const total = b.texts.length;
    const paused = !!M.autosavePaused[b.bookId];
    const forced = !!M.forced[b.bookId];
    const preparing = !!M.preparing[b.bookId] && M.done < total;
    const held = paused || M.done >= total || preparing ? null : !forced && M.policy === "never" ? "setting" : !forced && M.policy === "charging" && !M.charging ? "charger" : null;
    return { bookId: b.bookId, done: M.done, total, running: !paused && !held && M.done < total && M.model.status === "ready", paused, voice: M.voice, ...(held ? { held } : {}), ...(M.done < total && M.done > 0 ? { readySeconds: M.done * 60 } : {}), ...(preparing ? { preparing: true, etaSeconds: (total - M.done) * 30 } : {}) };
  };
  // "Prepare whole book now": one passage every 150 ms, playing or not, until the book is done.
  const prepRun = () => {
    clearInterval(M.prepTimer);
    M.prepTimer = setInterval(() => {
      const o = offline();
      if (!o || !M.preparing[o.bookId] || M.autosavePaused[o.bookId]) { clearInterval(M.prepTimer); return; }
      if (M.model.status !== "ready") return;
      const p = nextToSave();
      if (p) regular(p);
      if (M.done >= o.total) { delete M.preparing[o.bookId]; clearInterval(M.prepTimer); }
      emit("offline", offline());
    }, 150);
  };
  // A .narratebook unpacked natively (picker or AirDrop): waits in "pending" until the page takes it.
  const unpack = (pkg) => {
    M.imported[pkg.bookId] = true;
    // Its clips and its plan go where the app keeps them.
    M.stored[pkg.bookId + "|" + pkg.voice] = new Set(pkg.keys);
    M.plans[pkg.bookId + "|" + pkg.voice] = { ...pkg.plan, sections: pkg.plan.sections };
    M.pending.push({ bookId: pkg.bookId, title: pkg.title, voice: pkg.voice, clips: pkg.clips, bytes: pkg.bytes, manifest: pkg.manifest, book: pkg.book, extras: pkg.extras });
    return { bookId: pkg.bookId, title: pkg.title, voice: pkg.voice, clips: pkg.clips, bytes: pkg.bytes };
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
        if (M.state === "loading") play();
      }, 150);
    }, 120);
  };
  const dur = (i) => Math.max(0.3, M.book.texts[i].length * 0.012);
  const savePlace = () => { if (M.book) { M.places[M.book.bookId] = { i: M.index, t: Date.now() }; persist(); } };
  const stopClock = () => { clearInterval(M.timer); M.timer = null; };
  const wait = () => { stopClock(); if (M.state !== "loading") setState("loading"); ask(); };
  const startClock = () => {
    stopClock();
    if (!known(M.index)) { wait(); return; }
    if (!ready(M.index)) make(M.index, true);
    setState("playing");
    const tick = 0.1;
    M.timer = setInterval(() => {
      M.pos += tick * M.rate;
      const d = dur(M.index);
      const section = M.sections.find((x) => x && x.from <= M.index && M.index < x.to);
      const pause = (section.pauses[M.index - section.from] || 0) / 4000;
      if (M.pos >= d + pause) {
        M.pos = 0;
        if (M.index >= M.book.texts.length - 1) { stopClock(); setState("ended"); savePlace(); return; }
        M.index++;
        savePlace();
        if (!known(M.index)) { wait(); return; }
        emit("progress", { bookId: M.book.bookId, index: M.index, position: 0, duration: dur(M.index) });
      } else {
        emit("progress", { bookId: M.book.bookId, index: M.index, position: Math.min(M.pos, d), duration: d });
      }
      // Read ahead a little; save another passage now and then while that's allowed.
      for (let i = M.index; i < Math.min(M.index + 8, M.book.texts.length) && known(i); i++) if (!ready(i)) { make(i, false); break; }
      { const o = offline(); const p = o && o.running && nextToSave(); if (p) { regular(p); emit("offline", offline()); } }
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
      if (o.texts.length !== o.blockEnds.length || !o.plan || o.plan.sectionStarts[0] !== 0) throw new Error("loadBook is incomplete");
      const same = M.book && M.book.bookId === o.bookId && M.book.texts.join("|") === o.texts.join("|");
      if (same && M.plan.key === o.plan.key) return planReply();
      stopClock();
      M.book = o; M.rate = o.rate; M.pos = 0;
      const p = M.places[o.bookId];
      M.index = p && p.t > o.startUpdatedAt ? p.i : o.startIndex;
      openPlan(o.plan);
      if (M.preparing[o.bookId]) setTimeout(prepRun, 0);
      M.state = "idle";
      if (M.continuePlaying && M.continuePlaying.bookId === o.bookId && M.model.status === "ready") startClock();
      setTimeout(() => { const off = offline(); if (off) emit("offline", off); }, 0);
      if (M.oldAudio) { const n = M.oldAudio; M.oldAudio = 0; setTimeout(() => emit("improved", { bookId: o.bookId, sentences: n }), 0); }
      return planReply();
    },
    setPlan(o) {
      if (!M.book || M.book.bookId !== o.bookId) throw new Error("setPlan for a book that isn't open");
      const playing = M.state === "playing" || M.state === "loading";
      openPlan(o.plan);
      tidy();
      M.pos = 0;
      if (playing) startClock();
      emit("offline", offline());
      return planReply();
    },
    sendSections(o) {
      const receive = () => {
        if (!M.book || M.book.bookId !== o.bookId || M.plan.key !== o.planKey) return { missing: [] };
        for (const x of o.sections) addSection(x);
        tidy();
        persist();
        if (M.state === "loading" && M.model.status === "ready") startClock();
        emit("offline", offline());
        return { missing: missing() };
      };
      if (M.asleep || M.sections.filter(Boolean).length >= M.holdAfter) return new Promise((r) => M.held.push(() => r(receive())));
      return receive();
    },
    unloadBook() { stopClock(); M.continuePlaying = null; persist(); savePlace(); M.book = null; M.state = "idle"; return {}; },
    play: (o) => play(o.index),
    pause: () => pause(),
    seek(o) { M.index = o.index; M.pos = 0; savePlace(); emit("progress", { bookId: M.book.bookId, index: M.index, position: 0, duration: 0 }); if (o.play) return play(); stopClock(); setState("paused"); return snap(); },
    setRate(o) { M.rate = o.rate; return {}; },
    setVolume() { return {}; },
    setRouting(o) { M.model = { ...M.model, routing: o.mode === "cpu" ? "processor" : "automatic" }; return {}; },
    prepareModel() { loadModel(); return { ...M.model }; },
    modelStatus() { return { ...M.model }; },
    saveBookOffline(o) { delete M.autosavePaused[o.bookId]; if (o.force) M.forced[o.bookId] = true; persist(); const off = offline(); if (off) emit("offline", off); return off || { bookId: o.bookId, done: 0, total: 0, running: false, paused: false, voice: M.voice }; },
    stopSaving(o) { M.autosavePaused[o.bookId] = true; persist(); const off = offline(); if (off) emit("offline", off); return off || { bookId: o.bookId, done: 0, total: 0, running: false, paused: true, voice: M.voice }; },
    offlineProgress(o) { return offline() || { bookId: o.bookId, done: 0, total: 0, running: false, paused: !!M.autosavePaused[o.bookId], voice: M.voice }; },
    deleteBook() { return {}; },
    speak(o) { M.spoken.push(JSON.parse(o.section).passages.map((p) => p.phonemes).join(" ")); return new Promise((r) => setTimeout(() => r({ completed: true }), 150)); },
    stopSpeaking() { return {}; },
    getState() { return snap(); },
    setPowerPolicy(o) { M.policy = o.backgroundSave; const off = offline(); if (off) emit("offline", off); return {}; },
    // Kokoro-style durations: a few frames for every sound of the sentence, like the native side stores.
    wordTimings(o) {
      if (!M.book || M.book.bookId !== o.bookId || !M.refs[o.index] || !M.refs[o.index].length || !ready(o.index)) return { timing: null };
      const ids = M.refs[o.index].flatMap(({ p, n }) => [...p.phonemes].map((c) => SOUNDS[c]).filter((x) => x !== undefined).slice(p.sentences[n][3], p.sentences[n][4]));
      const d = dur(o.index);
      const per = 2;
      return { timing: { v: 1, sr: 24000, parts: [{ at: 0, spf: (d * 24000) / (per * ids.length), ids, dur: ids.map(() => per) }] }, seconds: d };
    },
    platformInfo() { return { onMac: M.onMac, appVersion: "1.0 (1)", packageFormat: 2 }; },
    prepareBook(o) { M.preparing[o.bookId] = true; delete M.autosavePaused[o.bookId]; persist(); if (M.book && M.book.bookId === o.bookId) prepRun(); const off = offline(); if (off) emit("offline", off); return off || { bookId: o.bookId, done: 0, total: 0, running: false, paused: false, voice: M.voice, preparing: true }; },
    stopPreparing(o) { delete M.preparing[o.bookId]; M.autosavePaused[o.bookId] = true; clearInterval(M.prepTimer); persist(); const off = offline(); if (off) emit("offline", off); return off || { bookId: o.bookId, done: 0, total: 0, running: false, paused: true, voice: M.voice }; },
    exportBook(o) {
      if (!o.bookId || !o.book) throw new Error("exportBook needs bookId and book");
      const total = M.book && M.book.bookId === o.bookId ? M.book.texts.length : undefined;
      if (!M.done) throw new Error("Nothing has been prepared for this book yet in this voice. Prepare it first, then send it.");
      M.exports.push({ ...o, keys: [...shelf()], plan: { key: M.plan.key, sections: M.sections } });
      const name = o.title.replace(/[\\/:?%*|"<>]/g, " ").trim() + ".narratebook";
      return new Promise((r) => {
        let k = 0;
        const t = setInterval(() => {
          k += 10;
          emit("export", { bookId: o.bookId, done: Math.min(k, M.done), total: M.done });
          if (k >= M.done) { clearInterval(t); r({ path: "/tmp/Narrate exports/" + name, name, bytes: 1234567, clips: M.done, voice: o.voice, ...(total ? { sentences: total, prepared: M.done } : {}) }); }
        }, 40);
      });
    },
    shareExport(o) { M.shared.push(o); return { completed: true, activity: o.mode === "save" ? "save" : "com.apple.UIKit.activity.AirDrop" }; },
    importBook() {
      if (window.__mockImportError) return Promise.reject(new Error(window.__mockImportError));
      const pkg = window.__mockPackage;
      if (!pkg) return { cancelled: true };
      return new Promise((r) => {
        emit("import", { name: pkg.name, done: 0, total: 0 });
        setTimeout(() => { emit("import", { name: pkg.name, done: 40, total: 97 }); }, 100);
        setTimeout(() => { const summary = unpack(pkg); emit("imported", summary); r(summary); }, 250);
      });
    },
    takeImportedBooks() { return { books: M.pending.slice() }; },
    finishImport(o) { M.pending = M.pending.filter((p) => p.bookId !== o.bookId); M.finished.push(o.bookId); return {}; },
    diagnostics() { return { text: "Native app\\n  (stand-in used by the contract test)\\n\\nNative events (last 1, oldest first)\\n  test  app-start" }; },
    removeListener() { return {}; },
    removeAllListeners() { M.listeners = {}; return {}; },
  };
  // Lock-screen style commands that start on the native side.
  M.remotePause = () => pause();
  M.remotePlay = () => play();
  const jump = (i) => { const playing = M.state === "playing"; H.seek({ index: i, play: playing }); };
  M.remoteNext = () => { let i = M.index; while (i < M.book.texts.length - 1 && !M.book.blockEnds[i]) i++; jump(Math.min(i + 1, M.book.texts.length - 1)); };
  // The app goes to the background: iOS suspends the page. And comes back: the page's calls get through, and it is brought up to date.
  M.sleep = () => { M.asleep = true; M.silent = true; };
  M.wake = () => {
    M.asleep = false; M.silent = false; M.holdAfter = Infinity;
    setState(M.state);
    if (M.book) emit("progress", { bookId: M.book.bookId, index: M.index, position: M.pos, duration: 0 });
    ask();
    for (const f of M.held.splice(0)) f();
  };
  // A book file arriving by AirDrop / "Open in Narrate" (natively: Capacitor's open-URL notification).
  M.airdrop = (pkg) => { const summary = unpack(pkg); emit("imported", summary); };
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

// ── Prepare on the Mac, send to the iPhone ──────────────────────────────────
// Both windows are iPhone-sized: an iPhone-only app runs in a fixed iPhone-size window on a Mac too.
async function newAppPage(init, viewport = { width: 393, height: 852 }) {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport });
  for (const [fn, arg] of init) await ctx.addInitScript(fn, arg);
  await ctx.addInitScript(MOCK);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => pageErrors.push(String(e)));
  p.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && pageErrors.push(m.text()));
  p.on("response", (r) => r.status() === 404 && missing.add(new URL(r.url()).pathname));
  return { ctx, p };
}

async function macToIPhone() {
  // The Mac: the same app ("Designed for iPhone"), with one pronunciation of its own.
  const { ctx: macCtx, p: mac } = await newAppPage([
    [() => { window.__mockOnMac = true; }],
    [() => { if (!localStorage.getItem("narrate-pronunciations")) localStorage.setItem("narrate-pronunciations", JSON.stringify({ state: { entries: [{ word: "harbor", say: "har-ber" }] }, version: 1 })); }],
  ]);
  const mev = (fn, arg) => mac.evaluate(fn, arg);
  const mcalls = (m) => mev((m) => window.__native.calls.filter((c) => c.method === m), m);
  await mac.goto(BASE);
  await mac.waitForSelector('input[type="file"]', { state: "attached" });
  await waitFor(async () => (await mcalls("platformInfo")).length > 0, 5000, "platformInfo on the Mac");
  await waitFor(async () => (await mev(() => window.__native.model.status)) === "ready", 5000, "Mac model ready");
  await mac.setInputFiles('input[type="file"]', await makePdf());
  await waitFor(async () => /^#edit-/.test(await mev(() => location.hash)), 30000, "Mac import");
  const macBookId = (await mev(() => location.hash)).replace("#edit-", "");
  await mev(() => (location.hash = ""));
  await mac.waitForSelector("text=Library");
  const macImportButtons = await mac.getByRole("button", { name: "Import book" }).count();
  await mac.getByRole("button", { name: /More actions for/ }).first().click();
  const menu = await mac.getByRole("menu").innerText();
  check("Mac: the book's menu offers “Prepare whole book now” and “Send to iPhone” (and no Import book)", /Prepare whole book now/.test(menu) && /Send to iPhone/.test(menu) && macImportButtons === 0, menu.split("\n").filter(Boolean));
  await mac.getByRole("menuitem", { name: "Prepare whole book now" }).click();
  await mac.waitForSelector("[data-seg]");
  await waitFor(async () => (await mcalls("prepareBook")).length > 0, 5000, "prepareBook");
  const order = await mev(() => window.__native.calls.map((c) => c.method).filter((m) => m === "loadBook" || m === "prepareBook"));
  check("Mac: it opens the book and starts preparing it natively (after the book is handed over)", order[0] === "loadBook" && order.includes("prepareBook"), order);

  await mac.click('button[aria-label="Offline narration"]');
  const panel = mac.locator("[data-radix-popper-content-wrapper]");
  await panel.getByText("Preparing this book").waitFor({ timeout: 5000 });
  await waitFor(async () => /about .* left/.test(await panel.getByTestId("prepare-status").innerText().catch(() => "")), 5000, "time left");
  const status = await panel.getByTestId("prepare-status").innerText();
  check("Mac: the popover shows preparing progress and the time left", /\d+ of \d+ sentences · about .* left/.test(status), status);
  await panel.getByRole("button", { name: "Pause" }).click();
  await waitFor(async () => (await mcalls("stopPreparing")).length > 0, 3000, "stopPreparing");
  const doneAtPause = await mev(() => window.__native.done);
  await sleep(500);
  await panel.getByRole("button", { name: "Continue preparing" }).waitFor({ timeout: 3000 });
  check("Mac: Pause stops preparing and offers to continue", (await mev(() => window.__native.done)) === doneAtPause, { doneAtPause });
  await panel.getByRole("button", { name: "Continue preparing" }).click();
  await panel.getByText("Ready to send to your iPhone").waitFor({ timeout: 20000 });
  check("Mac: preparing finishes the whole book", true, await mev(() => ({ done: window.__native.done, total: window.__native.book.texts.length })));
  // Layout: the Mac window (iPhone size), and wider in case it is ever made resizable.
  await mac.screenshot({ path: path.join(OUT, "mac-prepared-393.png") });
  for (const width of [1000, 1400]) {
    await mac.setViewportSize({ width, height: 900 });
    await sleep(400);
    await mac.screenshot({ path: path.join(OUT, `mac-prepared-${width}.png`) });
  }
  // Move the place to sentence 10 (it travels with the book).
  await mac.keyboard.press("Escape");
  await mac.click('[data-seg="10"]');
  await waitFor(async () => (await mev((id) => JSON.parse(localStorage.getItem("narrate-progress") ?? "{}").state?.progress?.[id]?.position?.segment, macBookId)) === 10, 3000, "Mac place saved");
  await mac.click('button[aria-label="Offline narration"]');

  await panel.getByRole("button", { name: "Send to iPhone" }).click();
  await waitFor(async () => (await mev(() => window.__native.shared.length)) > 0, 5000, "shareExport");
  const exported = (await mev(() => window.__native.exports))[0];
  const shared = (await mev(() => window.__native.shared))[0];
  const storedBook = await mev(async (id) => {
    const req = indexedDB.open("narrate");
    const db = await new Promise((r) => (req.onsuccess = () => r(req.result)));
    const tx = db.transaction("books").objectStore("books").get(id);
    return new Promise((r) => (tx.onsuccess = () => r(tx.result)));
  }, macBookId);
  const book = JSON.parse(exported.book);
  const extras = JSON.parse(exported.extras);
  check(
    "Mac: “Send to iPhone” writes the book file with the stored book, its place and pronunciations, then opens the share sheet",
    exported.bookId === macBookId && JSON.stringify(book) === JSON.stringify(storedBook) && extras.pronunciations?.some((e) => e.word === "harbor") && typeof extras.narrationVersion === "string" && extras.progress?.position?.segment === 10 && shared.mode === "share" && shared.anchor?.width > 0,
    { voice: exported.voice, title: exported.title, extras: Object.keys(extras), share: { mode: shared.mode, anchor: Boolean(shared.anchor) } },
  );
  await panel.getByText(/\.narratebook · 1 MB/).waitFor({ timeout: 3000 });
  await panel.getByRole("button", { name: "Save to a folder…" }).click();
  await waitFor(async () => (await mev(() => window.__native.shared.length)) > 1, 3000, "save panel");
  check("Mac: the file and its size are shown; “Save to a folder…” reuses it in the save panel", (await mev(() => window.__native.exports.length)) === 1 && (await mev(() => window.__native.shared[1].mode)) === "save");
  const macTexts = (await mcalls("loadBook"))[0].options.texts;
  const macKeys = await mev(() => window.__native.refs.map((x) => x.map((y) => y.key)));
  await macCtx.close();

  // The iPhone: a fresh app with an empty library. The "file" is what the Mac wrote.
  const pkg = { name: exported.title + ".narratebook", bookId: macBookId, title: exported.title, voice: exported.voice, clips: exported.keys.length, bytes: 1234567, keys: exported.keys, plan: exported.plan, manifest: JSON.stringify({ format: "narratebook", formatVersion: 2 }), book: exported.book, extras: exported.extras };
  const { ctx: phoneCtx, p: phone } = await newAppPage([[(p) => { window.__mockPackage = p; }, pkg]]);
  const pev = (fn, arg) => phone.evaluate(fn, arg);
  const pcalls = (m) => pev((m) => window.__native.calls.filter((c) => c.method === m), m);
  await phone.goto(BASE);
  await phone.getByRole("button", { name: "Import book" }).waitFor({ timeout: 5000 });
  check("iPhone: the library offers “Import book” (no Mac-only actions)", (await phone.getByText("Prepare whole book now").count()) === 0);
  await phone.getByRole("button", { name: "Import book" }).click();
  await phone.getByText(/is ready to listen offline/).waitFor({ timeout: 5000 });
  await waitFor(async () => (await pcalls("finishImport")).length > 0, 3000, "finishImport");
  const pron = await pev(() => JSON.parse(localStorage.getItem("narrate-pronunciations") ?? "{}").state?.entries ?? []);
  const badge = await phone.getByText("Ready to listen offline").count();
  check(
    "iPhone: “Import book” adds the book to the library, ready offline, with the Mac's pronunciations",
    (await phone.getByRole("heading", { name: exported.title }).count()) > 0 && badge > 0 && pron.some((e) => e.word === "harbor") && (await pcalls("finishImport"))[0].options.bookId === macBookId,
    { badge, pronunciations: pron.map((e) => e.word) },
  );
  await phone.screenshot({ path: path.join(OUT, "iphone-imported-library.png") });
  await pev((id) => (location.hash = `#book-${id}`), macBookId);
  await phone.waitForSelector("[data-seg]");
  await waitFor(async () => (await pcalls("loadBook")).length > 0, 5000, "iPhone loadBook");
  const phoneTexts = (await pcalls("loadBook"))[0].options.texts;
  await waitFor(async () => (await pcalls("sendSections")).length > 0, 5000, "the plan being checked");
  await sleep(500);
  const phoneKeys = await pev(() => window.__native.refs.map((x) => x.map((y) => y.key)));
  const sentParts = (await pcalls("sendSections")).length;
  check(
    "iPhone: the imported book sounds exactly as on the Mac: every clip is found, and the plan needn't be made again",
    JSON.stringify(phoneTexts) === JSON.stringify(macTexts) && JSON.stringify(phoneKeys) === JSON.stringify(macKeys) && sentParts === 1 && (await pev(() => window.__native.made.length)) === 0,
    { sentences: phoneTexts.length, clips: phoneKeys.flat().length, sectionsSent: `${sentParts} of ${exported.plan.sections.length} (to check)`, made: await pev(() => window.__native.made.length) },
  );
  check("iPhone: it opens at the place it had on the Mac", (await pcalls("loadBook"))[0].options.startIndex === 10, (await pcalls("loadBook"))[0].options.startIndex);
  await phone.click('button[aria-label="Offline narration"]');
  await phone.locator("[data-radix-popper-content-wrapper]").getByText("Ready to listen offline").waitFor({ timeout: 5000 });
  await phone.screenshot({ path: path.join(OUT, "iphone-imported-reader.png") });
  check("iPhone: the offline popover says “Ready to listen offline” (nothing to generate)", true);
  await phone.keyboard.press("Escape");
  await phone.click('button[aria-label="Play"]');
  await waitFor(async () => (await pev(() => window.__native.state)) === "playing", 5000, "imported book playing");
  await sleep(1500);
  check("iPhone: it plays without making anything", (await pev(() => window.__native.made.length)) === 0);
  await phone.click('button[aria-label="Pause"]');

  // AirDrop / "Open in Narrate": the app gets the file and tells the page.
  const second = { ...pkg, bookId: "0f0f0f0f-aaaa-4bbb-8ccc-123456789abc", title: "A second book", book: JSON.stringify({ ...JSON.parse(pkg.book), id: "0f0f0f0f-aaaa-4bbb-8ccc-123456789abc", title: "A second book" }) };
  await pev(() => (location.hash = ""));
  await phone.waitForSelector("text=Library");
  await pev((p) => window.__native.airdrop(p), second);
  await phone.getByRole("heading", { name: "A second book" }).waitFor({ timeout: 5000 });
  check("iPhone: a book file arriving by AirDrop is added by itself", (await pcalls("finishImport")).some((c) => c.options.bookId === second.bookId));

  // A file this app can't use: refused with a plain message.
  const refusal =
    "This book was prepared before Narrate's narration improved, and its audio can't be used any more. Open the book in Narrate on your Mac, prepare it again, then send it.";
  await pev((m) => (window.__mockImportError = m), refusal);
  await phone.getByRole("button", { name: "Import book" }).click();
  await phone.getByText("Couldn't import this book").waitFor({ timeout: 5000 });
  check("iPhone: an incompatible file is refused with a plain message", (await phone.getByText(refusal).count()) > 0);
  await phoneCtx.close();
}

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
      // The mark must be there to see: a box behind the active sentence, in a solid enough colour.
      word: [...document.querySelectorAll(".word-mark")].some((m) => {
        const r = m.getBoundingClientRect();
        const lines = active ? [...active.getClientRects()] : [];
        const alpha = Number(/rgba\(.*, ([\d.]+)\)/.exec(getComputedStyle(m).backgroundColor)?.[1] ?? 1);
        return r.width > 5 && r.height > 10 && alpha >= 0.4 && lines.some((l) => r.top < l.bottom && r.bottom > l.top && r.left < l.right + 4 && r.right > l.left - 4);
      }),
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
    load.bookId === bookId && load.texts.length > segCount && [load.blockEnds, load.headings, load.chapters].every((x) => x.length === load.texts.length) && load.chapterTitles.length === 3,
    { sentences: load.texts.length, onPage: segCount, voice: load.plan.voice, rate: load.rate },
  );
  await waitFor(async () => (await ev(() => window.__native.sections.filter(Boolean).length)) === load.plan.sectionStarts.length, 15000, "the whole plan");
  const planned = await ev(() => ({ pauses: [...new Set(window.__native.sections.flatMap((x) => x.pauses))].sort((a, b) => a - b), passages: window.__native.sections.flatMap((x) => x.passages).length, silent: window.__native.refs.filter((x) => !x.length).length, first: window.__native.sections[0].passages[0].phonemes }));
  check(
    "then how it's spoken, section by section, the listener's first",
    (await calls("sendSections"))[0].options.planKey === load.plan.key && JSON.parse((await calls("sendSections"))[0].options.sections[0]).from === 0 && planned.passages > 10 && planned.silent === 0,
    { sections: load.plan.sectionStarts.length, passages: planned.passages, first: planned.first.slice(0, 40) },
  );
  check("titles, paragraphs and sentences have their own pauses; paragraph ends are sent separately", planned.pauses.includes(1300) && planned.pauses.includes(1600) && planned.pauses.includes(900) && planned.pauses.some((p) => p > 0 && p < 600) && load.blockEnds.filter(Boolean).length < load.texts.length, { pauses: planned.pauses.filter((p) => p >= 600), titles: load.headings.filter(Boolean).length, paragraphs: load.blockEnds.filter(Boolean).length });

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
    // (The two are read one after the other: a sentence may have ended in between.)
    if (Math.abs(u.activeSeg - n.index) > 1) mismatches++;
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
  // Into the middle of a passage: a short starter first, then the book's own passages, whole.
  const mid = await ev(() => { const M = window.__native; M.stored = {}; M.memory.clear(); return M.refs.findIndex((x, i) => i > 14 && x.length === 1 && x[0].n === 1 && x[0].p.sentences.length >= 3); });
  if (mid < 0) throw new Error("no passage left to jump into");
  await ev(() => { window.__native.made = []; window.__native.setCharging(false); });
  await page.click(`[data-seg="${mid}"]`);
  await sleep(300);
  await page.click('button[aria-label="Play"]');
  await waitFor(async () => (await ev(() => window.__native.made.filter((x) => x.kind === "regular").length)) > 0, 8000, "regular passages after the starter");
  const made = await ev(() => window.__native.made);
  const starters = made.filter((x) => x.kind === "starter");
  check(
    "after a jump into a passage: a starter from that sentence, the rest of it, then whole passages",
    made[0].kind === "starter" && made[0].at === mid && starters.every((x) => x.key === made[0].key) && made.findIndex((x) => x.kind === "regular") === starters.length,
    made.slice(0, 4).map((x) => `${x.kind} ${x.at}+${x.n}`),
  );
  await page.click('button[aria-label="Pause"]');
  await waitFor(async () => (await native()).state === "paused", 3000, "paused after the jump");
  await ev(() => window.__native.setCharging(true));

  // The lock screen's "next": a paragraph on, though every sentence has a pause after it now.
  await ev(() => window.__native.remoteNext());
  await sleep(300);
  const para = await ev(() => {
    const el = document.querySelector('[data-active="true"]');
    const i = Number(el.getAttribute("data-seg"));
    return { i, was: window.__native.book.blockEnds.lastIndexOf(1, i - 2), first: window.__native.book.blockEnds[i - 1] === 1, firstOnPage: el.parentElement.querySelector("[data-seg]") === el };
  });
  check("lock screen: the next button goes to the start of the next paragraph", para.first && para.firstOnPage && para.i > mid, { from: mid, ...para });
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
  await waitFor(async () => (await calls("setPlan")).length > 0, 8000, "setPlan");
  const voicePlan = (await calls("setPlan")).at(-1).options.plan;
  check("choosing another voice sends how that voice speaks (no reload of the book, the listener's part along with it)", voicePlan.voice === "bf_emma" && voicePlan.key !== load.plan.key && voicePlan.sections.length === 1 && (await calls("loadBook")).length === loadsBefore, { voice: voicePlan.voice, pace: voicePlan.pace });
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
  const waitingText = await page.locator("[data-radix-popper-content-wrapper]").filter({ hasText: "only while your iPhone is charging" }).innerText();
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

  // ── A pronunciation fix: only what it touches is made again ───────────────
  await page.click('button[aria-label="Pause"]');
  // Open the book again at the word's place, so its chapter is on the page.
  const rare = await ev(() => window.__native.book.texts.findIndex((t) => t.includes("vicarage")));
  await ev((i) => window.Capacitor.nativePromise("NarrateAudio", "seek", { index: i, play: false }), rare);
  await ev(() => { location.hash = ""; });
  await page.waitForSelector("text=Library");
  await ev((id) => { window.__native.calls = []; location.hash = `#book-${id}`; }, bookId);
  await page.waitForSelector(`[data-seg="${rare}"]`);
  const keysOf = () => ev(() => window.__native.refs.map((x) => x.map((y) => y.key).join()));
  await waitFor(async () => (await ev(() => window.__native.sections.filter(Boolean).length)) === load.plan.sectionStarts.length, 15000, "the whole plan again");
  await ev(() => { const M = window.__native; for (const x of M.refs.flat()) M.stored[M.book.bookId + "|" + M.voice].add(x.key); M.made = []; });
  const keysBefore = await keysOf();
  await page.locator(`[data-seg="${rare}"]`).scrollIntoViewIfNeeded();
  await ev((i) => {
    const el = document.querySelector(`[data-seg="${i}"]`);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.data.indexOf("vicarage");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + "vicarage".length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      return;
    }
  }, rare);
  await page.getByRole("button", { name: "Fix pronunciation" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("kun-tree").fill("vick-er-idge house");
  await dialog.getByRole("button", { name: "Hear the new pronunciation" }).click();
  await waitFor(async () => (await ev(() => window.__native.spoken.length)) > 0, 5000, "the preview");
  await dialog.getByRole("button", { name: "Hear it as it's said now" }).click();
  await waitFor(async () => (await ev(() => window.__native.spoken.length)) > 1, 5000, "the preview of the present pronunciation");
  const [tried, now] = await ev(() => window.__native.spoken.slice(-2));
  check("the preview says the word with the new sounds, before it's saved", tried !== now && /hˈWs/.test(tried) && !/hˈWs/.test(now), { tried, now });
  await dialog.locator('button[type="submit"]').click();
  await waitFor(async () => (await calls("setPlan")).length > 0, 8000, "setPlan after the fix");
  await waitFor(async () => (await ev(() => window.__native.sections.filter(Boolean).length)) === load.plan.sectionStarts.length, 15000, "the whole plan after the fix");
  await page.keyboard.press("Escape");
  const keysAfter = await keysOf();
  const changed = keysAfter.map((k, i) => (k === keysBefore[i] ? -1 : i)).filter((i) => i >= 0);
  await ev((id) => window.Capacitor.nativePromise("NarrateAudio", "prepareBook", { bookId: id }), bookId);
  await waitFor(async () => ev(() => window.__native.done === window.__native.book.texts.length), 15000, "the book made complete again");
  const remade = await ev(() => window.__native.made.map((x) => x.key));
  const leftOver = await ev(() => { const M = window.__native; const used = new Set(M.refs.flat().map((x) => x.key)); return [...M.stored[M.book.bookId + "|" + M.voice]].filter((k) => !used.has(k)).length; });
  check(
    "a pronunciation fix remakes only the passages it touches, and their old audio goes",
    changed.includes(rare) && changed.length <= 15 && remade.length > 0 && remade.length <= 5 && leftOver === 0,
    { sentence: rare, changedSentences: changed.length, of: keysAfter.length, passagesRemade: remade.length },
  );

  // ── The page is suspended before the whole plan is there ──────────────────
  await ev(() => { location.hash = ""; });
  await page.waitForSelector("text=Library");
  await ev((id) => {
    const M = window.__native;
    M.plans = {}; M.stored = {}; M.made = []; M.oldAudio = 512;
    delete M.places[id];
    M.setCharging(false);
    M.holdAfter = 1; // the rest of the plan doesn't get through
  }, bookId);
  await ev((id) => { const k = "narrate-progress"; const s = JSON.parse(localStorage.getItem(k)); s.state.progress[id].position.segment = 0; localStorage.setItem(k, JSON.stringify(s)); }, bookId);
  await ev((id) => (location.hash = `#book-${id}`), bookId);
  await page.waitForSelector("[data-seg]");
  await waitFor(async () => (await ev(() => window.__native.sections.filter(Boolean).length)) === 1, 8000, "the first section");
  check("audio from before passages: the page says it's being made again", await page.getByText("This book's audio is being made again.").first().waitFor({ timeout: 4000 }).then(() => true, () => false));
  const from = await ev(() => window.__native.sections.find(Boolean).to);
  await page.click(`[data-seg="${from - 3}"]`);
  await sleep(200);
  if ((await native()).state !== "playing") await page.click('button[aria-label="Play"]');
  await waitFor(async () => (await native()).state === "playing", 5000, "playing the end of what's there");
  await ev(() => window.__native.sleep());
  await waitFor(async () => (await native()).state === "loading", 15000, "running out in the background");
  const ranOut = await native();
  check("in the background it plays all it has, then waits", ranOut.index === from, { at: ranOut.index, sectionsThere: await ev(() => window.__native.sections.filter(Boolean).length) });
  await ev(() => { window.__native.calls = []; window.__native.wake(); });
  await waitFor(async () => (await native()).state === "playing", 8000, "playing again after waking");
  await waitFor(async () => (await ev(() => window.__native.sections.filter(Boolean).length)) === load.plan.sectionStarts.length, 8000, "the rest of the plan");
  await sleep(400);
  const awake = await ui();
  check("back in the app: the page sends the rest and playback goes on by itself", awake.button === "Pause" && awake.activeSeg >= from, { at: awake.activeSeg, sent: (await calls("sendSections")).length });
  await ev(() => window.__native.setCharging(true));

  // ── A model that can't load: falls back like the web version ──────────────
  await page.click('button[aria-label="Pause"]');
  await ev(() => {
    window.__native.failModel = true;
    window.__native.model = { status: "idle", progress: 0, routing: "automatic" };
  });
  await page.click('button[aria-label="Play"]');
  const fellBack = await waitFor(async () => (await page.getByText("Using your device's voice for now").count()) > 0, 6000, "fallback toast").catch(() => false);
  check("if the native model can't load, narration falls back to the device voice", Boolean(fellBack));

  await macToIPhone();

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
