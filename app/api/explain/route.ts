import { NextResponse } from "next/server";
import { buildUserPrompt, getStyle, STYLE_IDS, SYSTEM_PROMPT } from "@/lib/explain/styles";
import { resolveLlm, streamLlm, UpstreamError } from "@/lib/explain/providers.server";

/**
 * POST /api/explain
 * Body: { text, style, context?, bookTitle?, chapterTitle? }
 * Streams the explanation as text/plain. Errors before streaming are JSON
 * `{ code, message }`; errors mid-stream append STREAM_ERROR_MARKER + message.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STREAM_ERROR_MARKER = "\u0000NARRATE_ERROR:";
const MAX_PASSAGE = 6000;
const MAX_CONTEXT = 2500;

function error(code: string, message: string, status: number) {
  return NextResponse.json({ code, message }, { status });
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return error("BAD_REQUEST", "Request body must be JSON.", 400);
  }

  const text = typeof body.text === "string" ? body.text.trim() : "";
  const styleId = typeof body.style === "string" ? body.style : "feynman";
  if (!text) return error("BAD_REQUEST", "Select some text to explain.", 400);
  if (!STYLE_IDS.includes(styleId as never)) return error("BAD_REQUEST", "Unknown explanation style.", 400);

  const llm = resolveLlm();
  if (!llm) {
    return error(
      "NO_PROVIDER",
      "No language model is connected. Add ANTHROPIC_API_KEY or OPENAI_API_KEY to .env.local and restart the server.",
      503,
    );
  }

  const style = getStyle(styleId);
  const user = buildUserPrompt({
    text: text.slice(0, MAX_PASSAGE),
    context: typeof body.context === "string" ? body.context.slice(0, MAX_CONTEXT) : undefined,
    bookTitle: typeof body.bookTitle === "string" ? body.bookTitle.slice(0, 200) : undefined,
    chapterTitle: typeof body.chapterTitle === "string" ? body.chapterTitle.slice(0, 200) : undefined,
  });
  const system = `${SYSTEM_PROMPT}\n\nStyle: ${style.label}. ${style.prompt}`;

  const upstream = streamLlm(llm, { system, user, maxTokens: 900, signal: request.signal });

  // Pull the first chunk before responding so auth/rate-limit errors come back as proper JSON.
  let first: IteratorResult<string>;
  try {
    first = await upstream.next();
  } catch (err) {
    if (err instanceof UpstreamError) return error(err.status === 429 ? "RATE_LIMIT" : "UPSTREAM", err.message, err.status);
    if ((err as { name?: string })?.name === "AbortError") return error("ABORTED", "Cancelled.", 499);
    return error("UPSTREAM", "Couldn't reach the language model. Check the server's network connection.", 502);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (!first.done && first.value) controller.enqueue(encoder.encode(first.value));
        if (!first.done) {
          for await (const chunk of upstream) controller.enqueue(encoder.encode(chunk));
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          const message = err instanceof Error ? err.message : "The explanation was interrupted.";
          controller.enqueue(encoder.encode(STREAM_ERROR_MARKER + message));
        }
      } finally {
        controller.close();
      }
    },
    cancel() {
      void upstream.return(undefined);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Narrate-Provider": `${llm.provider}:${llm.model}`,
    },
  });
}
