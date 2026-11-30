import { NextResponse } from "next/server";

/** GET /api/tts/voices?provider=elevenlabs — lists the account's ElevenLabs voices. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const provider = new URL(request.url).searchParams.get("provider");
  if (provider !== "elevenlabs") return NextResponse.json({ message: "Unknown provider." }, { status: 400 });
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ message: "ELEVENLABS_API_KEY is not set." }, { status: 503 });
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key } });
    if (!res.ok) return NextResponse.json({ message: `ElevenLabs returned ${res.status}.` }, { status: 502 });
    const data = (await res.json()) as {
      voices: Array<{ voice_id: string; name: string; labels?: Record<string, string>; category?: string }>;
    };
    return NextResponse.json({
      voices: data.voices.map((v) => ({
        id: v.voice_id,
        name: v.name,
        description: [v.labels?.accent, v.labels?.description, v.labels?.gender].filter(Boolean).join(", ") || v.category,
      })),
    });
  } catch {
    return NextResponse.json({ message: "Couldn't reach ElevenLabs." }, { status: 502 });
  }
}
