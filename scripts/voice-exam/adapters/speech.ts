/** Narrate's own phonemizer (lib/text/speech), the one meant for every platform. */
import { loadSpeech, phonemizeAsync } from "../../../lib/text/speech";

export const name = "Narrate lib/text/speech";
let ready: Promise<void> | null = null;
export async function phonemize(text: string) {
  await (ready ??= loadSpeech("us"));
  const r = await phonemizeAsync(text, {});
  return { phonemes: r.phonemes, tokens: r.tokens.map((t) => ({ start: t.start, end: t.end, phonemes: t.phonemes })) };
}
