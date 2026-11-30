"use client";

import { capability, type SampleFn } from "@/lib/platform/claude";
import { buildUserPrompt, getStyle, SYSTEM_PROMPT, type ExplanationStyleId } from "./styles";

/**
 * Explanation client. On the Claude-hosted page it asks Claude directly
 * through the page's `sample` capability (no API key needed). Running
 * locally, it streams from this app's /api/explain route. Either way every
 * failure becomes an ExplainError with a code the UI can act on.
 */

export type ExplainErrorCode = "NO_PROVIDER" | "OFFLINE" | "TIMEOUT" | "RATE_LIMIT" | "UPSTREAM" | "BAD_REQUEST" | "ABORTED";

export class ExplainError extends Error {
  constructor(
    public code: ExplainErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ExplainError";
  }
}

export interface ExplainRequest {
  text: string;
  style: ExplanationStyleId;
  context?: string;
  bookTitle?: string;
  chapterTitle?: string;
}

const IDLE_TIMEOUT_MS = 30_000;
/** The route appends this (then a message) if the upstream model fails mid-stream. */
export const STREAM_ERROR_MARKER = "\u0000NARRATE_ERROR:";

/** Streams an explanation; `onText` receives the WHOLE answer so far. */
export async function streamExplanation(req: ExplainRequest, onText: (text: string) => void, signal?: AbortSignal): Promise<void> {
  const sample = await capability<SampleFn>("sample");
  if (sample) return viaClaude(sample, req, onText, signal);
  let whole = "";
  return viaServer(
    req,
    (chunk) => {
      whole += chunk;
      onText(whole);
    },
    signal,
  );
}

/** The full instruction + passage, as one message (also used for "Ask Claude"). */
export function explanationPrompt(req: ExplainRequest, maxPassage = 6000, maxContext = 2500): string {
  const style = getStyle(req.style);
  return `${SYSTEM_PROMPT}\n\nStyle: ${style.label}. ${style.prompt}\n\n${buildUserPrompt({
    text: req.text.slice(0, maxPassage),
    context: req.context?.slice(0, maxContext),
    bookTitle: req.bookTitle,
    chapterTitle: req.chapterTitle,
  })}`;
}

/** Opens Claude with the explanation request ready to send (for copies of Narrate with no built-in model). */
export function askClaudeUrl(req: ExplainRequest): string {
  return `https://claude.ai/new?q=${encodeURIComponent(explanationPrompt(req, 2500, 900))}`;
}

async function viaClaude(sample: SampleFn, req: ExplainRequest, onText: (t: string) => void, signal?: AbortSignal) {
  const prompt = explanationPrompt(req);
  try {
    const res = await sample(prompt, {
      signal,
      cache: false,
      onText: ({ text }) => {
        if (text && text !== "Thinking...") onText(text);
      },
    });
    if (res.text) onText(res.text);
  } catch (err) {
    const e = err as { code?: string; message?: string; name?: string };
    if (signal?.aborted || e?.name === "AbortError") throw new ExplainError("ABORTED", "Cancelled.");
    if (e?.code === "not_granted") throw new ExplainError("NO_PROVIDER", "Explanations are turned off for this page. Allow Claude to answer when asked, then try again.");
    if (e?.code === "rate_limited") throw new ExplainError("RATE_LIMIT", "Claude is busy. Wait a moment and try again.");
    throw new ExplainError("UPSTREAM", e?.message || "Claude couldn't answer. Try again.");
  }
}

async function viaServer(req: ExplainRequest, onChunk: (chunk: string) => void, signal?: AbortSignal): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new ExplainError("OFFLINE", "You're offline. Reconnect to generate explanations.");
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort);
  let idle: ReturnType<typeof setTimeout> = setTimeout(abort, IDLE_TIMEOUT_MS);
  let timedOut = false;
  const resetIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, IDLE_TIMEOUT_MS);
  };

  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: controller.signal,
    });
    if (res.status === 404 || res.status === 405) {
      throw new ExplainError("NO_PROVIDER", "This copy of Narrate has no explanation service.");
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { code?: ExplainErrorCode; message?: string } | null;
      throw new ExplainError(body?.code ?? (res.status === 429 ? "RATE_LIMIT" : "UPSTREAM"), body?.message ?? `The explanation service returned ${res.status}.`);
    }
    if (!res.body) throw new ExplainError("UPSTREAM", "The explanation service sent an empty response.");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    resetIdle();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdle();
      const text = decoder.decode(value, { stream: true });
      const marker = text.indexOf(STREAM_ERROR_MARKER);
      if (marker >= 0) {
        if (marker > 0) onChunk(text.slice(0, marker));
        throw new ExplainError("UPSTREAM", text.slice(marker + STREAM_ERROR_MARKER.length) || "The explanation was interrupted.");
      }
      if (text) onChunk(text);
    }
  } catch (err) {
    if (err instanceof ExplainError) throw err;
    if ((err as { name?: string })?.name === "AbortError") {
      if (timedOut) throw new ExplainError("TIMEOUT", "The explanation took too long to arrive. Try again.");
      throw new ExplainError("ABORTED", "Cancelled.");
    }
    throw new ExplainError("OFFLINE", "Couldn't reach the explanation service. Check your connection and try again.");
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener("abort", abort);
  }
}
