/**
 * Entry point for the Claude-hosted build (`npm run build:hosted`).
 * Same app as the Next.js version, bundled by Vite with relative asset paths
 * so it can be served from any location.
 */
import "@fontsource-variable/inter";
import "@fontsource-variable/literata";
import "@fontsource-variable/literata/wght-italic.css";
import "../app/globals.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/components/app";
import { Providers } from "@/components/providers";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Providers>
      <App />
    </Providers>
  </StrictMode>,
);
