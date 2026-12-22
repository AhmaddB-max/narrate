"use client";

import { ClaudeVoiceProvider } from "./claude-voice";
import { isNativeApp } from "@/lib/platform/native";
import { KokoroProvider } from "./kokoro/provider";
import { NativeNarratorProvider } from "./native/provider";
import { RemoteProvider } from "./remote";
import type { ProviderId, TTSProvider } from "./types";
import { WebSpeechProvider } from "./web-speech";

/**
 * Provider registry. To add an engine: implement TTSProvider, add its id to
 * ProviderId in ./types.ts, register it here, and (for cloud engines) teach
 * app/api/tts/route.ts how to call it.
 */

export type AppEnvironment = "claude" | "server" | "static";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  description: string;
  /** Server-side env var that enables it, if any. */
  envKey?: string;
  /** Where this engine works: the Claude-hosted page, a Next.js server, or the static offline app. */
  where: Array<AppEnvironment>;
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "kokoro",
    label: "Natural narrator",
    description: "A free open-source voice model (Kokoro) that runs on this device. One-time download, then works offline.",
    where: ["server", "static"],
  },
  { id: "web-speech", label: "Device voices", description: "The voices built into your device. Free and private, but less natural.", where: ["claude", "server", "static"] },
  {
    id: "claude",
    label: "Claude voices",
    description: "Natural voices from Claude. Available in Chrome and Edge on a computer, not on phones or Safari.",
    where: ["claude"],
  },
  { id: "openai", label: "OpenAI", description: "Natural cloud voices. Needs OPENAI_API_KEY on the server.", envKey: "OPENAI_API_KEY", where: ["server"] },
  {
    id: "elevenlabs",
    label: "ElevenLabs",
    description: "Studio-grade cloud voices. Needs ELEVENLABS_API_KEY on the server.",
    envKey: "ELEVENLABS_API_KEY",
    where: ["server"],
  },
];

const instances = new Map<ProviderId, TTSProvider>();

export function getProvider(id: ProviderId): TTSProvider {
  let p = instances.get(id);
  if (!p) {
    p =
      id === "web-speech"
        ? new WebSpeechProvider()
        : id === "claude"
          ? new ClaudeVoiceProvider()
          : id === "kokoro"
            ? isNativeApp()
              ? new NativeNarratorProvider()
              : new KokoroProvider()
          : new RemoteProvider(id, PROVIDERS.find((x) => x.id === id)!.label);
    instances.set(id, p);
  }
  return p;
}
