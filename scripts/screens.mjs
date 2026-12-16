// Screenshots of the main screens, for docs/screens/ (before/after a design change).
//
//   npm run build:pwa-fake && node scripts/screens.mjs dist-pwa-fake after
//
// Uses the fake voice build (no model download) and the sample book. Light and
// dark, desktop and iPhone-size. Uses the globally installed `playwright`.
import { execSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(execSync("npm root -g").toString().trim() + "/");
const { chromium } = require("playwright");

const DIST = path.resolve(process.argv[2] ?? "dist-pwa-fake");
const PREFIX = process.argv[3] ?? "after";
const OUT = path.resolve("docs/screens");
const PDF = path.resolve("samples/the-keeper-of-light.pdf");
mkdirSync(OUT, { recursive: true });
if (!existsSync(path.join(DIST, "index.html"))) throw new Error(`No build in ${DIST}`);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".wasm": "application/wasm", ".bcmap": "application/octet-stream", ".pfb": "application/octet-stream", ".ttf": "font/ttf" };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const file = path.join(DIST, p);
  if (!file.startsWith(DIST) || !existsSync(file) || statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const BASE = `http://127.0.0.1:${server.address().port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });

async function session(theme, device) {
  const phone = device === "phone";
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    deviceScaleFactor: phone ? 2 : 1,
    isMobile: phone,
    hasTouch: phone,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  await context.addInitScript(`
    window.__fakeConfig = { initMs: 200, synthMs: 60, secsPerChar: 0.06 };
    try { localStorage.setItem("theme", "${theme}"); } catch {}
  `);
  const page = await context.newPage();
  await page.goto(BASE);
  await page.waitForSelector('input[type="file"]', { state: "attached" });
  await page.setInputFiles('input[type="file"]', PDF);
  for (let i = 0; i < 300 && !/^#edit-/.test(await page.evaluate(() => location.hash)); i++) await sleep(100);
  const id = (await page.evaluate(() => location.hash)).replace("#edit-", "");
  return { context, page, id };
}

async function shoot(page, name) {
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, `${PREFIX}-${name}.png`) });
  console.log("saved", `${PREFIX}-${name}.png`);
}

async function playFor(page, ms) {
  await page.click('button[aria-label="Play"]');
  await sleep(ms);
}

for (const [theme, device] of [
  ["light", "desktop"],
  ["dark", "desktop"],
  ["light", "phone"],
  ["dark", "phone"],
]) {
  const { context, page, id } = await session(theme, device);
  const tag = `${device}-${theme}`;
  await page.evaluate(() => (location.hash = ""));
  await page.waitForSelector("text=Library", { timeout: 5000 }).catch(() => {});
  await shoot(page, `library-${tag}`);
  await page.evaluate((b) => (location.hash = `#book-${b}`), id);
  await page.waitForSelector("[data-seg]");
  await shoot(page, `reader-${tag}`);
  await playFor(page, 4500);
  await shoot(page, `playing-${tag}`);
  // A "now playing" view, where there is one.
  const opener = await page.$('[aria-label="Open now playing"]');
  if (opener) {
    await opener.click();
    await shoot(page, `now-playing-${tag}`);
    await page.keyboard.press("Escape");
    await sleep(300);
  }
  await page.click('button[aria-label="Pause"]').catch(() => {});
  if (device === "phone" && theme === "light") {
    await page.click('button[aria-label="Settings"]');
    await shoot(page, `settings-${tag}`);
  }
  await context.close();
}

await browser.close();
server.close();
