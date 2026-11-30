import { NextResponse } from "next/server";

/**
 * POST /api/tts — proxies cloud text-to-speech so API keys stay on the server.
 * Body: { provider: "openai" | "elevenlabs", text, voice? }  →  audio/mpeg
 *
 * Add a provider: add a branch below and a matching RemoteProvider entry in
 * lib/tts/registry.ts.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CHARS = 4000;

function fail(message: string, status: number) {
  return NextResponse.json({ message }, { status });
}

export async function POST(request: Request) {
  let body: { provider?: string; text?: string; voice?: string };
  try {
    body = await request.json();
  } catch {
    return fail("Request body must be JSON.", 400);
  }
  const text = (body.text ?? "").trim().slice(0, MAX_CHARS);
  if (!text) return fail("Nothing to read.", 400);

  try {
    let upstream: Response;
    if (body.provider === "openai") {
      const key = process.env.OPENAI_API_KEY;
      if (!key) return fail("OpenAI voices need OPENAI_API_KEY on the server.", 503);
      const model = process.env.OPENAI_TTS_MODEL || "gpt-4o-mini-tts";
      const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
      upstream = await fetch(`${base}/audio/speech`, {
        method: "POST",
        signal: request.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          voice: body.voice || "alloy",
          input: text,
          response_format: "mp3",
          // Honoured by gpt-4o-mini-tts; ignored by older tts-1 models.
          instructions: "Narrate like a skilled audiobook reader: warm, unhurried, natural phrasing and expressive but restrained.",
        }),
      });
    } else if (body.provider === "elevenlabs") {
      const key = process.env.ELEVENLABS_API_KEY;
      if (!key) return fail("ElevenLabs voices need ELEVENLABS_API_KEY on the server.", 503);
      const voice = encodeURIComponent(body.voice || "21m00Tcm4TlvDq8ikWAM");
      upstream = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
        method: "POST",
        signal: request.signal,
        headers: { "content-type": "application/json", "xi-api-key": key, accept: "audio/mpeg" },
        body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2" }),
      });
    } else {
      return fail("Unknown voice provider.", 400);
    }

    if (!upstream.ok || !upstream.body) {
      const status = upstream.status === 429 ? 429 : 502;
      const reason =
        upstream.status === 401 || upstream.status === 403
          ? "the API key was rejected"
          : upstream.status === 429
            ? "too many requests — wait a moment"
            : `error ${upstream.status}`;
      return fail(`The voice service failed: ${reason}.`, status);
    }
    return new Response(upstream.body, {
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") return fail("Cancelled.", 499);
    return fail("Couldn't reach the voice service. Check the server's network connection.", 502);
  }
}
