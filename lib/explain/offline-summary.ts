import { splitSentences } from "@/lib/text/sentences";

/**
 * Extractive summary used when no LLM is configured: scores each sentence by
 * the frequency of its meaningful words and keeps the top ones in their
 * original order. Crude next to an LLM, but useful and fully offline.
 */
const STOP = new Set(
  "a an the and or but if then of in on at to for from by with as is are was were be been being it its this that these those he she they we you i his her their our your not no so than too very can could would should will just into over under about after before because while which who whom what when where why how all any each more most other some such only own same also there here".split(
    " ",
  ),
);

export function offlineSummary(text: string, maxSentences = 3): string {
  const sentences = splitSentences(text);
  if (sentences.length <= maxSentences) return sentences.join(" ");
  const freq = new Map<string, number>();
  const tokens = (s: string) => s.toLowerCase().match(/\p{L}[\p{L}'’-]*/gu)?.filter((w) => w.length > 2 && !STOP.has(w)) ?? [];
  for (const s of sentences) for (const w of tokens(s)) freq.set(w, (freq.get(w) ?? 0) + 1);
  const scored = sentences.map((s, i) => {
    const t = tokens(s);
    const score = t.reduce((n, w) => n + (freq.get(w) ?? 0), 0) / Math.max(4, t.length) + (i === 0 ? 0.5 : 0);
    return { s, i, score };
  });
  const keep = scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSentences)
    .sort((a, b) => a.i - b.i);
  return keep.map((k) => k.s).join(" ");
}
