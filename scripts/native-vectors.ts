/**
 * Writes what the website's code makes of a test book and of (made-up and, if given, real)
 * audio, for the app's Swift port to be checked against. Used by scripts/test-native-logic.mjs.
 *
 *   npx tsx scripts/native-vectors.ts <folder> [text file] [folder with real passages]
 *
 * Real passages: <name>.json {passage, ids, durations, sampleRate} + <name>.f32 (samples).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { nativePlan, sectionJson } from "../lib/tts/native/speech";
import { splitSentences } from "../lib/text/sentences";
import { gapMs, joinParts, splitPassage, type Passage, type SentenceClip } from "../lib/tts/passages";
import { BookSpeech, type PlanSegment } from "../lib/tts/speech-plan";
import { encodePhonemes } from "../lib/tts/timing";

const [out, textFile, realDir] = process.argv.slice(2);
if (!out) throw new Error("Say where to write.");
mkdirSync(out, { recursive: true });

// ── A book ─────────────────────────────────────────────────────────────────
const long = `The committee, which had met every Thursday since the flood, ${"and which kept its papers in a tin box under the stairs, where the damp could not reach them, ".repeat(9)}voted at last to go home.`;
const paragraphs = [
  "He read the letter where they live. It cost $3.50, and the well-known doctor paid. “Really?” she asked.",
  "The countries were quiet. In 1994, King Charles I was only a memory… Nobody spoke. The wind had wound itself round the house, and the old men of the village, who had seen many winters, said nothing at all about it.",
  "— * —",
  "“No.” “Yes!” He laughed.",
  "“Go on,” she said.",
  long,
  "A plain sentence follows. Then another one, a little longer than the first, to fill the page. And a third.",
];
const segments: PlanSegment[] = [];
const add = (text: string, block: string, isHeading = false) => {
  const s = isHeading ? [text] : block.endsWith("long") ? [text] : splitSentences(text);
  s.forEach((t, j) => segments.push({ text: t, blockId: block, isHeading, endsBlock: j === s.length - 1 }));
};
for (let c = 0; c < 6; c++) {
  add(`Chapter ${["I", "II", "III", "IV", "V", "VI"][c]}`, `h${c}`, true);
  if (c % 2) add("The road north", `t${c}`, true);
  for (let k = 0; k < 16; k++) add(paragraphs[(k + c) % paragraphs.length], paragraphs[(k + c) % paragraphs.length] === long ? `b${c}.${k}.long` : `b${c}.${k}`);
}
if (textFile)
  readFileSync(textFile, "utf8")
    .split(/\r?\n\s*\r?\n/)
    .forEach((p, b) => add(p.replace(/\s+/g, " ").trim() || "—", `x${b}`, /^CHAPTER /i.test(p) && p.length < 60));

const f32 = (name: string, x: Float32Array) => writeFileSync(path.join(out, name), Buffer.from(x.buffer, x.byteOffset, x.byteLength));

/** Something like speech: a hum for sounds, near-silence for pauses, with the pauses' length as Kokoro gives them. */
let seed = 5;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
function voice(p: Passage, sampleRate: number, spf: number, style: "normal" | "tight" | "noise"): { samples: Float32Array; ids: number[]; durations: number[] } {
  const ids = [0, ...encodePhonemes(p.phonemes), 0];
  const durations = ids.map((id) => (id === 0 ? 8 + Math.floor(rnd() * 6) : id <= 15 ? (style === "tight" ? 1 : 6 + Math.floor(rnd() * 14)) : id === 16 ? 1 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 5)));
  const samples = new Float32Array(durations.reduce((a, b) => a + b, 0) * spf - Math.floor(rnd() * 40));
  let at = 0;
  ids.forEach((id, k) => {
    const n = durations[k] * spf;
    const amp = style === "noise" ? 0.2 : id > 16 ? 0.05 + rnd() * 0.3 : 0.00001 + rnd() * 0.00005;
    for (let i = 0; i < n && at + i < samples.length; i++) samples[at + i] = amp * Math.sin((at + i) * 0.05 * (1 + (id % 7))) + (rnd() - 0.5) * 0.0001;
    at += n;
  });
  return { samples, ids, durations };
}

async function main() {
  const vectors: Record<string, unknown> = {};
  const books = [];
  for (const [voiceId, overrides] of [
    ["af_heart", []],
    ["bm_george", [{ word: "village", say: "vil-ij" }]],
    ["af_heart^af_jessica*0.35", []],
  ] as const) {
    const speech = new BookSpeech(segments, { voice: voiceId, overrides });
    await speech.ensureAll();
    const plan = nativePlan(speech, segments, overrides);
    books.push({
      plan,
      count: segments.length,
      headings: segments.map((s) => s.isHeading),
      ends: segments.map((s) => s.endsBlock),
      sections: plan.sectionStarts.map((i) => sectionJson(speech, i)),
      sentences: segments.map((_, i) => ({
        keys: speech.clips(i)!.map((r) => r.key),
        pause: speech.pauseAfter(i),
        starters: speech.starters(i)!.map((p) => ({ regular: !p.starter, ids: encodePhonemes(p.phonemes), sentences: p.sentences.map((s) => [s.index, s.part, s.parts, s.tokenStart, s.tokenEnd]) })),
      })),
    });
  }
  vectors.books = books;
  const strings = [...new Set(segments.map((s) => s.text)), "ðə tɹˈAn, wʌz! ɾʔ ɑ̃ “x” — [zz] ünï 123", ""];
  vectors.encode = strings.map((s) => ({ text: s, ids: encodePhonemes(s) }));

  const splits: unknown[] = [];
  let made: SentenceClip[][] = [];
  const split = (name: string, p: Passage, a: { samples: Float32Array; ids: number[]; durations: number[] }, sampleRate: number) => {
    const clips = splitPassage(p, { samples: a.samples, sampleRate, ids: a.ids, durations: a.durations });
    f32(`${name}.in.f32`, a.samples);
    if (clips) {
      f32(`${name}.out.f32`, Float32Array.from(clips.flatMap((c) => Array.from(c.samples))));
      made.push(clips);
    }
    splits.push({
      name,
      sampleRate,
      passage: { key: p.key, phonemes: p.phonemes, speed: p.speed, seconds: p.seconds, sentences: p.sentences.map((s) => [s.index, s.part, s.parts, s.tokenStart, s.tokenEnd]) },
      ids: a.ids,
      durations: a.durations,
      clips: clips && clips.map((c) => ({ index: c.index, part: c.part, parts: c.parts, length: c.samples.length, lead: c.lead, tail: c.tail, timing: c.timing })),
    });
  };
  const book = new BookSpeech(segments, { voice: "af_heart" });
  await book.ensure(0);
  const plan = book.passages(0)!.slice(0, 24);
  plan.forEach((p, k) => split(`normal${k}`, p, voice(p, 24000, 600, "normal"), 24000));
  plan.slice(0, 6).forEach((p, k) => split(`tight${k}`, p, voice(p, 24000, 600, "tight"), 24000));
  plan.slice(0, 4).forEach((p, k) => split(`noise${k}`, p, voice(p, 24000, 600, "noise"), 24000));
  plan.slice(0, 4).forEach((p, k) => split(`rate${k}`, p, voice(p, 16000, 401, "normal"), 16000));
  // Hardly any audio: a few samples, less than the steps the loudness is measured in.
  for (const n of [1, 5, 130, 700, 3000]) {
    const a = voice(plan[1], 24000, 600, "normal");
    split(`tiny${n}`, plan[1], { ...a, samples: a.samples.slice(2000, 2000 + n) }, 24000);
  }
  // Durations that belong to something else.
  const a = voice(plan[2], 24000, 600, "normal");
  split("wrong-ids", plan[1], a, 24000);
  split("short-durations", plan[2], { ...a, durations: a.durations.slice(1) }, 24000);
  if (realDir)
    for (const f of readdirSync(realDir).filter((x) => x.endsWith(".json")).sort()) {
      const r = JSON.parse(readFileSync(path.join(realDir, f), "utf8"));
      const b = readFileSync(path.join(realDir, f.replace(/json$/, "f32")));
      split(`real-${f.replace(/\.json$/, "")}`, r.passage, { samples: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), ids: r.ids, durations: r.durations }, r.sampleRate);
    }
  vectors.splits = splits;

  // Joining the parts of a long sentence: any clips will do.
  made = made.filter((c) => c.length > 1 && c[0].timing.sr === 24000);
  vectors.joins = made.map((clips, k) => {
    const j = joinParts(clips);
    f32(`join${k}.in.f32`, Float32Array.from(clips.flatMap((c) => Array.from(c.samples))));
    f32(`join${k}.out.f32`, j.samples);
    return {
      clips: clips.map((c) => ({ index: c.index, part: c.part, parts: c.parts, length: c.samples.length, lead: c.lead, tail: c.tail, timing: c.timing })),
      joined: { index: j.index, part: j.part, parts: j.parts, length: j.samples.length, lead: j.lead, tail: j.tail, timing: j.timing },
    };
  });
  vectors.gaps = made.flat().flatMap((c, k, all) =>
    [0, 260, 470, 900, 1600].flatMap((pause) => [
      { pause, tail: c.tail, lead: all[k + 1]?.lead ?? null, gap: gapMs(pause, c, all[k + 1] ?? null) },
      { pause, tail: c.tail, lead: null, gap: gapMs(pause, c, null) },
    ]),
  );
  writeFileSync(path.join(out, "vectors.json"), JSON.stringify(vectors));
  console.log(`${segments.length} sentences × ${books.length} voices, ${splits.length} passages cut, ${made.length} joined`);
}
void main();
