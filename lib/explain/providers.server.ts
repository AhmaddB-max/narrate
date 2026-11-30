import "server-only";

/**
 * Server-side LLM adapters for explanations. Each adapter turns a prompt into
 * an async stream of text deltas. Add another provider by writing one more
 * adapter with the same signature and wiring it into `resolveLlm()`.
 *
 * Environment:
 *   LLM_PROVIDER        "anthropic" | "openai" (optional; auto-detected from keys)
 *   ANTHROPIC_API_KEY   ANTHROPIC_MODEL (default claude-sonnet-5-5)
 *   OPENAI_API_KEY      OPENAI_MODEL (default gpt-4.1-mini), OPENAI_BASE_URL (any OpenAI-compatible API)
 */

export type LlmProviderId = "anthropic" | "openai";

export interface LlmConfig {
  provider: LlmProviderId;
  model: string;
  apiKey: string;
  baseUrl?: string;
}

export interface StreamInput {
  system: string;
  user: string;
  maxTokens: number;
  signal?: AbortSignal;
}

export class UpstreamError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function resolveLlm(): LlmConfig | null {
  const preferred = process.env.LLM_PROVIDER?.trim().toLowerCase();
  const anthropic = process.env.ANTHROPIC_API_KEY?.trim();
  const openai = process.env.OPENAI_API_KEY?.trim();
  const useAnthropic = anthropic && (preferred === "anthropic" || !preferred || !openai);
  if (useAnthropic && preferred !== "openai") {
    return { provider: "anthropic", apiKey: anthropic, model: process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5-5" };
  }
  if (openai) {
    return {
      provider: "openai",
      apiKey: openai,
      model: process.env.OPENAI_MODEL?.trim() || "gpt-4.1-mini",
      baseUrl: (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(/\/$/, ""),
    };
  }
  return null;
}

/** Parse a Server-Sent Events body into `data:` payloads. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line.startsWith("data:")) yield line.slice(5).trim();
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function upstreamError(res: Response, name: string): Promise<UpstreamError> {
  let detail = "";
  try {
    const j = (await res.json()) as { error?: { message?: string } };
    detail = j.error?.message ?? "";
  } catch {
    /* not JSON */
  }
  if (res.status === 401 || res.status === 403) return new UpstreamError(`${name} rejected the API key.`, 502);
  if (res.status === 429) return new UpstreamError(`${name} is rate-limiting requests. Wait a moment and try again.`, 429);
  return new UpstreamError(`${name} returned an error${detail ? `: ${detail}` : ` (${res.status})`}.`, 502);
}

export async function* streamAnthropic(cfg: LlmConfig, input: StreamInput): AsyncGenerator<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: input.signal,
    headers: {
      "content-type": "application/json",
      "x-api-key": cfg.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: input.maxTokens,
      system: input.system,
      stream: true,
      messages: [{ role: "user", content: input.user }],
    }),
  });
  if (!res.ok || !res.body) throw await upstreamError(res, "Anthropic");
  for await (const data of sseData(res.body)) {
    try {
      const evt = JSON.parse(data) as { type: string; delta?: { type: string; text?: string }; error?: { message: string } };
      if (evt.type === "content_block_delta" && evt.delta?.type === "text_delta" && evt.delta.text) yield evt.delta.text;
      if (evt.type === "error") throw new UpstreamError(evt.error?.message ?? "Anthropic stream error", 502);
    } catch (e) {
      if (e instanceof UpstreamError) throw e;
    }
  }
}

export async function* streamOpenAI(cfg: LlmConfig, input: StreamInput): AsyncGenerator<string> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    signal: input.signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({
      model: cfg.model,
      stream: true,
      max_tokens: input.maxTokens,
      messages: [
        { role: "system", content: input.system },
        { role: "user", content: input.user },
      ],
    }),
  });
  if (!res.ok || !res.body) throw await upstreamError(res, "OpenAI");
  for await (const data of sseData(res.body)) {
    if (data === "[DONE]") return;
    try {
      const evt = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> };
      const text = evt.choices?.[0]?.delta?.content;
      if (text) yield text;
    } catch {
      /* keep-alive or partial line */
    }
  }
}

export function streamLlm(cfg: LlmConfig, input: StreamInput): AsyncGenerator<string> {
  return cfg.provider === "anthropic" ? streamAnthropic(cfg, input) : streamOpenAI(cfg, input);
}
