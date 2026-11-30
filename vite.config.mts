import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const root = path.dirname(fileURLToPath(import.meta.url));

/**
 * Two static builds of the same app:
 *   npm run build:hosted  → dist-artifact/  the Claude-hosted page (Claude explanations, sync)
 *   npm run build:pwa     → dist-pwa/       the installable offline app (on-device narrator)
 */
const pwa = process.env.NARRATE_TARGET === "pwa";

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
    react(),
    tailwindcss(),
    ...(pwa
      ? [
          appleTags,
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
              globPatterns: ["**/*.{js,css,html,svg,png,woff2,gz,wasm,pfb,ttf}"],
              maximumFileSizeToCacheInBytes: 25 * 1024 * 1024,
              navigateFallback: "index.html",
              // The voice engine's WebAssembly runtime and the OCR engine come from a CDN on first use;
              // keep them forever after. (The voice model itself is stored by its own loader.)
              runtimeCaching: [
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
    outDir: path.join(root, pwa ? "dist-pwa" : "dist-artifact"),
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    assetsInlineLimit: 0,
  },
  logLevel: "warn",
});
