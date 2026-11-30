"use client";

import { useEffect, useState } from "react";
import { capability, isHostedOnClaude } from "@/lib/platform/claude";
import type { AppEnvironment } from "@/lib/tts/registry";

export interface AppConfig {
  /** Running as a Claude-hosted page (vs. a local/self-hosted Next.js server). */
  hosted: boolean;
  /** claude: Claude-hosted page; server: Next.js with API routes; static: the installable offline app. */
  env: AppEnvironment;
  llm: { provider: string; model: string } | null;
  tts: { openai: boolean; elevenlabs: boolean; claude: boolean };
}

let cached: AppConfig | null = null;
let inflight: Promise<AppConfig> | null = null;

async function detect(): Promise<AppConfig> {
  if (await isHostedOnClaude()) {
    const [sample, tts] = await Promise.all([capability("sample"), capability("tts")]);
    return {
      hosted: true,
      env: "claude",
      llm: sample ? { provider: "claude", model: "Claude" } : null,
      tts: { openai: false, elevenlabs: false, claude: Boolean(tts) },
    };
  }
  try {
    const r = await fetch("/api/config");
    if (!r.ok) throw new Error(String(r.status));
    if (!(r.headers.get("content-type") ?? "").includes("json")) throw new Error("no api");
    const c = (await r.json()) as Omit<AppConfig, "hosted" | "env">;
    return { hosted: false, env: "server", llm: c.llm, tts: { ...c.tts, claude: false } };
  } catch {
    return { hosted: false, env: "static", llm: null, tts: { openai: false, elevenlabs: false, claude: false } };
  }
}

export function loadAppConfig(): Promise<AppConfig> {
  if (cached) return Promise.resolve(cached);
  inflight ??= detect()
    .then((c) => (cached = c))
    .finally(() => (inflight = null));
  return inflight;
}

/** Which optional services (Claude, cloud voices) this copy of Narrate can use. */
export function useAppConfig(): AppConfig | null {
  const [config, setConfig] = useState<AppConfig | null>(cached);
  useEffect(() => {
    let alive = true;
    void loadAppConfig().then((c) => alive && setConfig(c));
    return () => {
      alive = false;
    };
  }, []);
  return config;
}
