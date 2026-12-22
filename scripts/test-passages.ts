/**
 * Tests for lib/tts/passages.ts: grouping sentences into passages, pauses, and cutting a
 * passage's audio back into sentences and words. Run: npx tsx scripts/test-passages.ts
 */
import {
  clipKeyOf,
  estimateSeconds,
  gapMs,
  joinParts,
  locate,
  MAX_PASSAGE_SECONDS,
  MAX_TOKENS,
  PAUSE_MS,
  pauseAfterMs,
  planFrom,
  planPassages,
  splitPassage,
  tokenCount,
  type Passage,
  type SpeechUnit,
} from "../lib/tts/passages";
import { encodePhonemes, phonemeWords } from "../lib/tts/timing";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail !== undefined && !ok ? `  — ${JSON.stringify(detail)}` : ""}`);
}

// ── A made-up book ─────────────────────────────────────────────────────────

let seed = 7;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
const WORDS = ["ðə", "tɹˈAn", "wʌz", "lˈAt", "əɡˈɛn", "mˈɑɹɡɹət", "stˈʊd", "æt", "plˈætfˌɔɹm", "ænd", "wˈɑʧt", "sˈɪɡnᵊl", "blˈɪŋk", "θɹu", "ɹˈAn"];
function sentence(words: number, end = "."): string {
  const w = Array.from({ length: words }, (_, i) => WORDS[Math.floor(rnd() * WORDS.length)] + (i % 9 === 8 && i < words - 2 ? "," : ""));
  return w.join(" ") + end;
}
function book(paragraphs: number, sizes = () => 1 + Math.floor(rnd() * 6), words = () => 3 + Math.floor(rnd() * 25)): SpeechUnit[] {
  const out: SpeechUnit[] = [];
  for (let b = 0; b < paragraphs; b++) {
    if (b % 12 === 0) out.push({ phonemes: "ʧˈæptəɹ fˈɔɹ", block: `h${b}`, kind: "heading" });
    const n = sizes();
    for (let i = 0; i < n; i++) out.push({ phonemes: sentence(words(), rnd() < 0.1 ? "?" : "."), block: `p${b}` });
  }
  return out;
}

const units = book(60);
const plan = planPassages(units, { voice: "af_heart" });

// ── Grouping ───────────────────────────────────────────────────────────────

const order = plan.flatMap((p) => p.sentences.map((s) => s.index));
check("every sentence is in the plan, once and in order", order.length === units.length && order.every((x, i) => x === i));
check(
  "no passage can exceed the length cap, even at the worst measured pace",
  plan.every((p) => p.tokens <= MAX_TOKENS && estimateSeconds(p.tokens, "af_heart", p.speed, true) <= MAX_PASSAGE_SECONDS),
);
check("token counts match the phonemes", plan.every((p) => p.tokens === tokenCount(p.phonemes)));
check(
  "each sentence's token range is that sentence",
  plan.every((p) => {
    const all = encodePhonemes(p.phonemes);
    return p.sentences.every((s) => {
      const u = units[s.index].phonemes;
      const want = encodePhonemes(/[.?!]$/.test(u) ? u : `${u}.`);
      const got = all.slice(s.tokenStart, s.tokenEnd);
      return got.length === want.length && got.every((x, i) => x === want[i]);
    });
  }),
);
const lone = plan.filter((p) => p.tokens < 60).length;
check("hardly any very short passes", lone <= plan.length * 0.05, { lone, of: plan.length });
check("a title is spoken with the text after it", plan.every((p) => units[p.sentences[p.sentences.length - 1].index].kind !== "heading"));
check("nothing runs on into the next title", plan.every((p) => p.sentences.slice(1).every((s, i) => units[s.index].kind !== "heading" || units[p.sentences[i].index].kind === "heading")));

for (const maxSeconds of [8, 12, 25, 60]) {
  const q = planPassages(units, { voice: "bm_george", maxSeconds });
  const longest = Math.max(...q.map((p) => estimateSeconds(p.tokens, "bm_george", p.speed, true)));
  check(`cap of ${maxSeconds} s is kept (longest, worst case: ${longest.toFixed(1)} s)`, longest <= maxSeconds && q.flatMap((p) => p.sentences).length >= units.length);
}

const long: SpeechUnit[] = [{ phonemes: sentence(90), block: "a" }, { phonemes: sentence(5), block: "a" }];
const lp = planPassages(long);
const parts = lp.flatMap((p) => p.sentences).filter((s) => s.index === 0);
check("a very long sentence is cut into numbered parts", parts.length >= 3 && parts.every((s, i) => s.part === i && s.parts === parts.length), parts);
check("…at commas", lp.filter((p) => p.sentences[p.sentences.length - 1].index === 0 && p.sentences[p.sentences.length - 1].part < parts.length - 1).every((p) => /,$/.test(p.phonemes)));
check("…and nothing is lost", lp.map((p) => p.phonemes).join(" ") === long.map((u) => u.phonemes).join(" "));
check("one endless word doesn't hang the planner", planPassages([{ phonemes: "a".repeat(900) + ".", block: 1 }]).length === 1);
check("sentences with nothing to say are skipped", planPassages([{ phonemes: "—", block: 1 }, { phonemes: "", block: 2 }]).length === 0);
check("empty book", planPassages([]).length === 0 && planFrom([], [], 0).first.length === 0);

// ── A pronunciation fix only touches its neighbourhood ─────────────────────

{
  let worst = 0;
  let total = 0;
  const keys = new Set(plan.map((p) => p.key));
  for (let i = 1; i < units.length; i += 5) {
    const fixed = units.map((u, k) => (k === i ? { ...u, phonemes: u.phonemes.replace(/^\S+/, "kˈʌntɹiz") } : u));
    const again = planPassages(fixed, { voice: "af_heart" });
    const fresh = again.filter((p) => !keys.has(p.key));
    worst = Math.max(worst, fresh.length);
    total += fresh.length;
    const touched = fresh.flatMap((p) => p.sentences.map((s) => s.index));
    if (!touched.includes(i)) check(`fix in sentence ${i} is made again`, false);
  }
  const n = Math.ceil((units.length - 1) / 5);
  check(`changing one word remakes few passages (average ${(total / n).toFixed(1)}, most ${worst})`, total / n < 2 && worst <= 12);
}
check("same text, same keys", planPassages(units, { voice: "af_heart" }).every((p, i) => p.key === plan[i].key));
check("another speed, other keys", planPassages(units, { voice: "af_heart", speed: 1 }).every((p) => !plan.some((q) => q.key === p.key)));
check("clip keys differ within a passage", clipKeyOf(plan[1], 0) !== clipKeyOf(plan[1], 1));

// ── Starting anywhere ──────────────────────────────────────────────────────

{
  let bad = 0;
  let slow = 0;
  for (let i = 0; i < units.length; i++) {
    const { first, next } = planFrom(units, plan, i, { voice: "af_heart" });
    const got = [...first, ...plan.slice(next)].flatMap((p) => p.sentences.map((s) => s.index));
    if (got[0] !== i || got.length !== units.length - i || got.some((x, k) => x !== i + k)) bad++;
    const own = estimateSeconds(first[0].sentences[0].tokenEnd, "af_heart", first[0].speed);
    if (first[0].sentences.length > 1 && first[0].seconds > Math.max(8, own) + 2.1) slow++;
    if (first.some((p) => estimateSeconds(p.tokens, "af_heart", p.speed, true) > MAX_PASSAGE_SECONDS)) bad++;
  }
  check("play from any sentence: starts exactly there, then continues without gaps or repeats", bad === 0, { bad });
  check("the first passage is short unless its one sentence is long", slow === 0, { slow });
}
{
  const at = locate(lp);
  const { first, next } = planFrom(long, lp, 0);
  check("starting on a cut sentence keeps its parts", [...first, ...lp.slice(next)].map((p) => p.phonemes).join(" ") === long.map((u) => u.phonemes).join(" "));
  check("locate finds every part", at.get(0)?.length === parts.length && at.get(1)?.length === 1);
}

// ── Pauses ─────────────────────────────────────────────────────────────────

{
  const u: SpeechUnit[] = [
    { phonemes: "ʧˈæptəɹ", block: 0, kind: "heading" },
    { phonemes: "ɐ.", block: 1 },
    { phonemes: "ɐ…", block: 1 },
    { phonemes: "ɐ.", block: 1 },
    { phonemes: "“ɐ.”", block: 2 },
    { phonemes: "“ɐ.”", block: 3 },
    { phonemes: "bˈi", block: 4, kind: "heading" },
    { phonemes: "ɐ.", block: 5 },
  ];
  const p = u.map((_, i) => pauseAfterMs(u, i));
  const spread = units.map((_, i) => pauseAfterMs(units, i)).filter((x) => Math.abs(x - PAUSE_MS.sentence) <= 80);
  const mean = spread.reduce((x, y) => x + y, 0) / spread.length;
  check("sentence pauses vary a little around their middle", new Set(spread).size > 20 && Math.abs(mean - PAUSE_MS.sentence) < 15, mean);
  check("…but the same sentence always gets the same one", pauseAfterMs(u, 1) === p[1] && Math.abs(p[1] - PAUSE_MS.sentence) <= 80);
  check("pauses follow the structure", JSON.stringify(p) === JSON.stringify([PAUSE_MS.afterHeading, p[1], PAUSE_MS.trailing, PAUSE_MS.paragraph, PAUSE_MS.turn, PAUSE_MS.beforeHeading, PAUSE_MS.afterHeading, 0]), p);
}

// ── Cutting audio ──────────────────────────────────────────────────────────

/** Fake speech: a tone wherever a phoneme sounds, near-silence at marks, spaces and the ends. */
function speak(p: Passage, late = 0) {
  const spf = 600;
  const ids = [0, ...encodePhonemes(p.phonemes), 0];
  const dur = ids.map((id, i) => (i === 0 ? 13 : i === ids.length - 1 ? 6 : id <= 15 ? 5 : id === 16 ? 2 : id >= 156 ? 1 : 2 + (i % 3)));
  const total = dur.reduce((a, b) => a + b, 0) * spf;
  const samples = new Float32Array(total);
  let at = 0;
  ids.forEach((id, i) => {
    // Spaces after a mark are silent; between words the voice carries on.
    const silent = id === 0 || (id >= 1 && id <= 15) || (id === 16 && ids[i - 1] <= 15);
    for (let k = 0; k < dur[i] * spf; k++) {
      const x = at + k + late;
      if (x < total) samples[x] = silent ? 0.0002 * Math.sin(k) : 0.3 * Math.sin((x * 2 * Math.PI * 180) / 24000);
    }
    at += dur[i] * spf;
  });
  return { samples, sampleRate: 24000, ids, durations: dur };
}
for (const late of [0, 500, -500]) {
  let ok = true;
  let words = true;
  let quietEdges = true;
  for (const p of plan.slice(0, 25)) {
    const clips = splitPassage(p, speak(p, late));
    if (!clips || clips.length !== p.sentences.length) {
      ok = false;
      continue;
    }
    clips.forEach((c, n) => {
      if (c.index !== p.sentences[n].index || c.samples.length < 2400) ok = false;
      if (Math.abs(c.samples[0]) > 0.001 || Math.abs(c.samples[c.samples.length - 1]) > 0.001) quietEdges = false;
      const w = phonemeWords(c.timing);
      const expected = units[c.index].phonemes.replace(/[.,?!“”"]/g, "").split(" ");
      if (w.map((x) => x.phonemes).join(" ") !== expected.join(" ")) words = false;
      if (w[0].start < 0 || w[w.length - 1].end > c.samples.length / 24000 + 0.03) words = false;
      // Speech begins where the timing says the first word does.
      if (Math.abs(w[0].start - (c.lead - late) / 24000) > 0.012) words = false;
    });
  }
  check(`sentences are cut out whole (sound ${late} samples off its timing)`, ok);
  check("…starting and ending in silence, without a click", quietEdges);
  check("…with every word's time", words);
}
{
  const p = plan.find((x) => x.sentences.length > 1)!;
  const a = speak(p);
  check("durations of another text are refused", splitPassage(plan.find((x) => x !== p)!, a) === null && splitPassage(p, { ...a, ids: a.ids.slice(1) }) === null);
  const clips = splitPassage(p, a)!;
  const own = ((clips[0].tail + clips[1].lead) / 24000) * 1000;
  check("the pause heard is the pause asked for", Math.abs(gapMs(480, clips[0], clips[1]) + own - 480) < 2);
  check("…or Kokoro's own, when that is longer", own > 100 && gapMs(own - 50, clips[0], clips[1]) === 0, own);
  check("MP3 overhead is taken off", gapMs(480, clips[0], clips[1], 60) === gapMs(480, clips[0], clips[1]) - 60);
}
{
  const clips = lp.flatMap((p) => splitPassage(p, speak(p))!).filter((c) => c.index === 0);
  const joined = joinParts(clips);
  const w = phonemeWords(joined.timing);
  check("parts of a long sentence join into one clip with all its words", w.length === 90 && w.every((x, i) => !i || x.start >= w[i - 1].start) && w[w.length - 1].end <= joined.samples.length / 24000);
}

console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);
