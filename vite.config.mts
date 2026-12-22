import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const root = path.dirname(fileURLToPath(import.meta.url));

/**
 * Static builds of the same app:
 *   npm run build:hosted  → dist-artifact/  the Claude-hosted page (Claude explanations, sync)
 *   npm run build:pwa     → dist-pwa/       the installable offline app (on-device narrator)
 *   npm run build:ios     → dist-ios/       the web part of the iPhone app (copied into ios/ by `cap sync`)
 */
const pwa = process.env.NARRATE_TARGET === "pwa";
const ios = process.env.NARRATE_TARGET === "ios";

/**
 * Test-only build (`npm run build:pwa-fake` → dist-pwa-fake/): swaps the real
 * voice model for test/fake-kokoro.worker.ts (tones of a known length, with
 * controllable delays and hangs) and exposes the app's stores to the test
 * script. Nothing under test/ is referenced by the normal source, so it can't
 * reach a production build; scripts/check-no-test-shim.mjs verifies that.
 */
const fakeKokoro = process.env.NARRATE_FAKE_KOKORO === "1";
const fakeKokoroPlugin: Plugin = {
  name: "narrate-fake-kokoro",
  enforce: "pre",
  transform(code, id) {
    const file = id.split("?")[0];
    if (file.endsWith("/lib/tts/kokoro/engine.ts")) {
      if (!code.includes('"./kokoro.worker.ts"')) throw new Error("fake-kokoro: worker URL not found in engine.ts");
      return code.replace('"./kokoro.worker.ts"', '"../../../test/fake-kokoro.worker.ts"');
    }
    if (file.endsWith("/artifact/main.tsx")) return `import "../test/test-hooks";\n${code}`;
    return null;
  },
};

/**
 * iPhone app build: the voice runs natively there (native/narrate-audio), so the
 * browser voice worker (kokoro-js + a 21 MB WebAssembly runtime) is swapped for
 * a tiny stand-in that reports itself unavailable. Keeps the app bundle small.
 */
const nativeVoicePlugin: Plugin = {
  name: "narrate-native-voice",
  enforce: "pre",
  transform(code, id) {
    const file = id.split("?")[0];
    if (!file.endsWith("/lib/tts/kokoro/engine.ts")) return null;
    if (!code.includes('"./kokoro.worker.ts"')) throw new Error("native-voice: worker URL not found in engine.ts");
    return code.replace('"./kokoro.worker.ts"', '"../native/no-web-voice.worker.ts"');
  },
};

/**
 * The offline app doesn't download the British dictionary until a British voice is chosen
 * (lib/platform/keep-dictionary.ts). This tells the page what the file is called.
 */
const dictionaryList: Plugin = {
  name: "narrate-dictionary-list",
  generateBundle(_, bundle) {
    const gb = Object.values(bundle).find((f) => f.type === "chunk" && f.name === "lexicon-gb");
    if (!gb) this.error("dictionary-list: no lexicon-gb chunk; the offline app couldn't keep British voices");
    this.emitFile({ type: "asset", fileName: "dictionaries.json", source: JSON.stringify({ gb: gb.fileName }) });
  },
};

const appleTags: Plugin = {
  name: "narrate-apple-tags",
  transformIndexHtml: (html) =>
    html.replace(
      "</head>",
      `    <link rel="apple-touch-icon" href="./icons/apple-touch-icon.png" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="Narrate" />
    <meta name="theme-color" content="#fafaf8" media="(prefers-color-scheme: light)" />
    <meta name="theme-color" content="#12151c" media="(prefers-color-scheme: dark)" />
  </head>`,
    ),
};

export default defineConfig({
  root: path.join(root, "artifact"),
  base: "./",
  publicDir: path.join(root, "public"),
  plugins: [
    ...(fakeKokoro ? [fakeKokoroPlugin] : []),
    ...(ios ? [nativeVoicePlugin] : []),
    react(),
    tailwindcss(),
    ...(pwa
      ? [
          appleTags,
          dictionaryList,
          VitePWA({
            registerType: "autoUpdate",
            injectRegister: "script-defer",
            manifest: {
              name: "Narrate",
              short_name: "Narrate",
              description: "Listen to any PDF like an audiobook, online or off.",
              start_url: "./",
              scope: "./",
              display: "standalone",
              background_color: "#fafaf8",
              theme_color: "#24477a",
              icons: [
                { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
                { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
                { src: "icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
              ],
            },
            workbox: {
              // Every file the app needs, stored on install so it opens with no connection.
              globPatterns: ["**/*.{js,css,html,svg,png,woff2,gz,wasm,pfb,ttf}", "dictionaries.json"],
              // …except the British dictionary, kept once a British voice is chosen (see runtimeCaching below).
              globIgnores: ["**/node_modules/**/*", "**/lexicon-gb-*.js"],
              maximumFileSizeToCacheInBytes: 25 * 1024 * 1024,
              navigateFallback: "index.html",
              // The voice engine's WebAssembly runtime and the OCR engine come from a CDN on first use;
              // keep them forever after. (The voice model itself is stored by its own loader.)
              runtimeCaching: [
                {
                  urlPattern: /\/assets\/lexicon-gb-[\w-]+\.js$/,
                  handler: "CacheFirst",
                  options: { cacheName: "narrate-dictionaries", matchOptions: { ignoreVary: true }, cacheableResponse: { statuses: [200] } },
                },
                {
                  urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/,
                  handler: "CacheFirst",
                  options: {
                    cacheName: "narrate-engines",
                    expiration: { maxEntries: 60 },
                    cacheableResponse: { statuses: [0, 200] },
                  },
                },
              ],
            },
          }),
        ]
      : []),
  ],
  resolve: { alias: { "@": root } },
  worker: { format: "es" },
  build: {
    outDir: path.join(root, fakeKokoro ? "dist-pwa-fake" : pwa ? "dist-pwa" : ios ? "dist-ios" : "dist-artifact"),
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    assetsInlineLimit: 0,
  },
  logLevel: "warn",
});
