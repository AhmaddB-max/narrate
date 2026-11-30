import { NextResponse } from "next/server";
import { resolveLlm } from "@/lib/explain/providers.server";

/** GET /api/config — which optional services are configured (never returns secrets). */
export const dynamic = "force-dynamic";

export function GET() {
  const llm = resolveLlm();
  return NextResponse.json({
    llm: llm ? { provider: llm.provider, model: llm.model } : null,
    tts: { openai: Boolean(process.env.OPENAI_API_KEY), elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY) },
  });
}
