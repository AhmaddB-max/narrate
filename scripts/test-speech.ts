/**
 * Speech checks. Run: npm run test:speech
 *
 * 1. Device and cloud voices: the text they are given, with the words they
 *    misread respelled (lib/text/pronounce). The natural narrator doesn't use
 *    this any more; its sounds are checked by test:g2p, passages by
 *    test:passages and the book plan by test:plan.
 * 2. The voice worker's core (lib/tts/kokoro/speak-passage.ts) with a stand-in
 *    model: a passage becomes one clip per sentence, and is spoken sentence by
 *    sentence when it can't be cut. Nothing is skipped.
 * 3. Word timings: exact ones from the narrator's own phonemes, and the two
 *    fallbacks (lined up by likeness, estimated).
 * 4. Voice blends, credits, and PDF line joining ("coun-" + "try").
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { CREDITS, DICTIONARY_NOTICE } from "../lib/credits";
import { joinAcrossLine } from "../lib/pdf/clean";
import { speakable } from "../lib/text/pronounce";
import { alone, speakPassage, type RunModel } from "../lib/tts/kokoro/speak-passage";
import { blendMelody, KOKORO_VOICES, STYLE_SIZE, voiceMix } from "../lib/tts/kokoro/voices";
import { gapMs, joinParts, speedFor, type Passage } from "../lib/tts/passages";
import { BookSpeech, tokenTimes, type PlanSegment } from "../lib/tts/speech-plan";
import { alignWords, encodePhonemes, estimateWords, phonemeWords, wordAt, type ClipTiming, type SpeechWord } from "../lib/tts/timing";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail !== undefined ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}

let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

async function main() {
// ── 1. Text for device and cloud voices ────────────────────────────────────

console.log("Text for device and cloud voices");
const CASES: Array<[text: string, spoken: string | null]> = [
  ["The country was quiet.", null],
  ["They watched a live concert.", null],
  ["He read the letter twice.", "He red the letter twice."],
  ["Please read it aloud.", null],
  ["Please close the door.", "Please cloze the door."],
  ["The house was close to the sea.", null],
  ["The lead pipe was heavy.", "The led pipe was heavy."],
  ["I used to swim every day.", "I yoost to swim every day."],
  ["A minute detail caught her eye.", "A my-noot detail caught her eye."],
  ["Chapter IV", "Chapter four"],
  ["Henry VIII had six wives.", "Henry the eighth had six wives."],
  ["I think, therefore I am.", null],
  ["Some fruits, e.g. apples, keep well.", "Some fruits, for example apples, keep well."],
  ["See Fig. 3 and pp. 12–14.", "See Figure 3 and pages 12–14."],
  ["Dr. Smith arrived.", null],
  ["It cost $5.50 in 1990.", null],
  ["The ﬁrst oﬃce was coun­try-wide.", "The first office was country-wide."],
  ["ᴛʜᴇ ᴄᴏᴜɴᴛʀʏ", "the country"],
  ["Rock & roll.", "Rock and roll."],
];
for (const [text, want] of CASES) {
  const got = speakable(text, "web").spoken;
  check(text, got === (want ?? text), got === (want ?? text) ? (want ? got : "unchanged") : `got “${got}”`);
}
check("your own pronunciation wins, also in the possessive", speakable("The Country’s flag.", "web", [{ word: "country", say: "kun-tree" }]).spoken === "The kun-tree's flag.");

// ── 2. Passage → clips ─────────────────────────────────────────────────────

console.log("\nThe voice worker's core, with a stand-in model");
const PARAGRAPHS = [
  ["Chapter Two"],
  ["He read the letter where they live.", "It cost $3.50, and the well-known doctor paid.", "“Really?” she asked.", "In 1994, King Charles I was only a memory."],
  ["The wind had wound itself round the house, and the old men said nothing at all about it.", "Nobody spoke.", "The country was quiet."],
];
const segments: PlanSegment[] = PARAGRAPHS.flatMap((p, b) => p.map((text, k) => ({ text, blockId: `b${b}`, isHeading: b === 0, endsBlock: k === p.length - 1 })));

const FRAME = 600;
type Pass = { ids: number[]; row: number; speed: number; frames: number[] };
/** Tones for sounds, silence for the rest, a random but plausible length for each token. */
function model(durations: "ok" | "none" | "wrong" | "throws" | "nonsense"): { run: RunModel; passes: Pass[] } {
  const passes: Pass[] = [];
  const run: RunModel = async (ids, row, speed) => {
    const frames = ids.map((id) => (id === 0 ? 10 : id === 16 ? 1 : id <= 15 ? 8 + Math.floor(rand() * 10) : 2 + Math.floor(rand() * 4)));
    const several = ids.length > 80;
    passes.push({ ids, row, speed, frames });
    if (durations === "throws" && several) throw new Error("out of memory");
    const samples = new Float32Array(frames.reduce((a, b) => a + b, 0) * FRAME);
    let at = 0;
    frames.forEach((n, k) => {
      if (ids[k] > 16) for (let i = at; i < at + n * FRAME; i++) samples[i] = Math.sin(i / 7) * 0.2;
      at += n * FRAME;
    });
    if (durations === "nonsense" && several) samples.fill(NaN);
    return { samples, sampleRate: 24000, durations: durations === "none" ? null : durations === "wrong" ? frames.slice(1) : frames };
  };
  return { run, passes };
}

const book = new BookSpeech(segments, { voice: "af_heart" });
await book.ensureAll();
const plan = book.passages(0)!;
const passage = plan.reduce((a, b) => (b.sentences.length > a.sentences.length ? b : a));
check("the test passage has several sentences", passage.sentences.length >= 3 && passage.tokens > 78, `${passage.sentences.length} sentences, ${passage.tokens} tokens`);

const covers = (p: Passage, clips: Array<{ index: number }>) => JSON.stringify(clips.map((c) => c.index)) === JSON.stringify(p.sentences.map((s) => s.index));
{
  const m = model("ok");
  const r = await speakPassage(passage, m.run);
  check("one pass, one clip per sentence", m.passes.length === 1 && !r.apart && covers(passage, r.clips), `${m.passes.length} pass, ${r.clips.length} clips`);
  check("the pass uses the passage's style row and speed", m.passes[0].row === passage.styleRow && m.passes[0].speed === speedFor("af_heart"), { row: m.passes[0].row, speed: m.passes[0].speed });
  // Every tone sample of the pass is in some clip: nothing audible was cut off.
  const tones = m.passes[0].ids.reduce((n, id, k) => n + (id > 16 ? m.passes[0].frames[k] * FRAME : 0), 0);
  const kept = r.clips.reduce((n, c) => n + c.samples.reduce((k, x) => k + (x !== 0 ? 1 : 0), 0), 0);
  check("no sound is lost at the cuts", kept / tones > 0.99, `${((kept / tones) * 100).toFixed(2)} % of the sound kept`);

  const gap = gapMs(470, r.clips[0], r.clips[1], 60);
  check("the gap makes up the pause that isn't there yet", Math.abs(gap + 60 + ((r.clips[0].tail + r.clips[1].lead) / 24000) * 1000 - 470) <= 1 || gap === 0, { gap });
}
{
  // Exact word times: the middle of each word, as the model timed it, lights that word.
  let words = 0;
  let wrong = 0;
  for (const p of plan) {
    const m = model("ok");
    const r = await speakPassage(p, m.run);
    const startOf = [0];
    m.passes[0].frames.forEach((f, k) => startOf.push(startOf[k] + f * FRAME));
    r.clips.forEach((c, n) => {
      const s = p.sentences[n];
      const u = book.unit(s.index)!;
      const times = tokenTimes(u.tokens, u.phonemes, c.timing)?.map((w) => ({ start: w.start, end: w.end, t0: w.from, t1: w.to }));
      const clipStart = startOf[1 + s.tokenStart] - c.timing.parts[0].at; // where the clip begins in the pass
      for (const t of u.tokens) {
        if (!t.isWord || !t.phonemes) continue;
        words++;
        const a = s.tokenStart + encodePhonemes(u.phonemes.slice(0, t.phonemeStart)).length;
        const b = s.tokenStart + encodePhonemes(u.phonemes.slice(0, t.phonemeEnd)).length;
        const middle = (startOf[1 + a] + startOf[1 + b]) / 2 - clipStart;
        if (!times || times[wordAt(times, middle / 24000, 0)]?.start !== t.start) wrong++;
      }
    });
  }
  check("each word is lit while it's said", words > 50 && wrong <= 1, `${words - wrong} of ${words} words`); // "well-known" shares one run of sound
}
for (const [kind, extra] of [["none", 1], ["wrong", 1], ["throws", 1], ["nonsense", 1]] as const) {
  const m = model(kind);
  let steps = 0;
  const r = await speakPassage(passage, m.run, { onStep: () => steps++ });
  const wanted = passage.sentences.map((_, n) => JSON.stringify(encodePhonemes(alone(passage, n).phonemes)));
  const said = m.passes.slice(extra).map((p) => JSON.stringify(p.ids.slice(1, -1)));
  check(
    `durations “${kind}”: sentence by sentence, all of it`,
    Boolean(r.apart) && covers(passage, r.clips) && steps === passage.sentences.length && JSON.stringify(said) === JSON.stringify(wanted) && r.clips.every((c) => c.samples.length > 2000),
    `${m.passes.length} passes: ${r.apart}`,
  );
}
{
  const m = model("none");
  const r = await speakPassage(passage, m.run, { canSplit: false });
  check("a model known to give no durations isn't asked for the whole passage first", m.passes.length === passage.sentences.length && covers(passage, r.clips) && r.clips.every((c) => c.timing.parts.length === 0));
  const silent: RunModel = async (ids) => ({ samples: new Float32Array(ids.length * FRAME), sampleRate: 24000, durations: ids.map(() => 1) });
  const err = await speakPassage(passage, silent).then(() => null, (e: Error) => e.message);
  check("silence is reported, not played", err !== null, String(err));
}
{
  // A sentence too long for one pass: its parts join into one clip with word times all the way.
  const long = Array.from({ length: 14 }, (_, i) => `the old men of the village, who had seen ${i + 2} winters, said nothing at all`).join(", and ");
  const b = new BookSpeech([{ text: `${long}.`, blockId: "x", isHeading: false, endsBlock: true }], { voice: "af_heart" });
  await b.ensureAll();
  const refs = b.clips(0)!;
  const clips = [];
  for (const r of refs) clips.push((await speakPassage(r.passage, model("ok").run)).clips[r.n]);
  const u = b.unit(0)!;
  const times = tokenTimes(u.tokens, u.phonemes, joinParts(clips).timing);
  check("a very long sentence: parts joined, a time for every word", refs.length > 1 && times?.length === u.tokens.filter((t) => t.isWord && t.phonemes).length, `${refs.length} parts, ${times?.length} words`);
}

// ── 3. Word timings: the fallbacks ─────────────────────────────────────────

console.log("\nWord timings without a match");
let totalWords = 0;
let wrong = 0;
for (let k = 0; k < segments.length * 3; k++) {
  const u = book.unit(k % segments.length)!;
  // Phonemes that no longer add up with the page's words: some short words merged ("of the" → "ʌvðə").
  const groups: Array<{ ph: string; owner: number }> = [];
  const words: SpeechWord[] = [];
  for (const t of u.tokens) {
    if (!t.isWord || !t.phonemes) continue;
    for (const ph of t.phonemes.split(" ")) groups.push({ ph, owner: words.length });
    words.push({ start: t.start, end: t.end, spoken: t.spoken });
  }
  for (let g = 0; g < groups.length - 1; g++)
    if (groups[g].ph.length <= 3 && groups[g + 1].owner !== groups[g].owner && rand() < 0.5) groups.splice(g, 2, { ph: groups[g].ph + groups[g + 1].ph, owner: -1 });
  const ids = [0, ...encodePhonemes(groups.map((g) => g.ph).join(" ")), 0];
  const timing: ClipTiming = { v: 1, sr: 24000, parts: [{ at: 0, spf: FRAME, ids, dur: ids.map((id) => (id === 16 ? 1 : 2 + Math.round(rand() * 4))) }] };
  const truth = phonemeWords(timing);
  const aligned = alignWords(words, truth);
  let bad = 0;
  words.forEach((_, k) => {
    const mine = groups.map((g, gi) => (g.owner === k ? gi : -1)).filter((gi) => gi >= 0);
    if (!mine.length) return; // merged into a neighbour: no ground truth
    totalWords++;
    if (!aligned || wordAt(aligned, (truth[mine[0]].start + truth[mine[mine.length - 1]].end) / 2, 0) !== k) bad++;
  });
  wrong += bad;
}
check("lined up by likeness: ≥ 95 % of the words", totalWords > 40 && wrong / totalWords <= 0.05, `${totalWords - wrong}/${totalWords}`);
{
  const s = speakable("A short sentence, with a pause.", "web");
  const est = estimateWords(s.display, s.words, 2.0);
  check("estimate covers the clip in order", est.length === s.words.length && est.every((x, i) => i === 0 || x.t0 >= est[i - 1].t1), est.map((x) => x.t0.toFixed(2)));
  check("estimate leaves a pause after a comma", est[3].t0 - est[2].t1 > est[1].t0 - est[0].t1, { afterComma: (est[3].t0 - est[2].t1).toFixed(3), plain: (est[1].t0 - est[0].t1).toFixed(3) });
  check("no word before the speech starts", wordAt(est, 0, 0) === -1 && wordAt(est, 0.1) === 0);
}

// ── 4. Voices, PDF line joining ────────────────────────────────────────────

console.log("\nVoices");
{
  const lively = KOKORO_VOICES.find((v) => v.name === "Heart, livelier")!;
  const mix = voiceMix(lively.id);
  check("“Heart, livelier” is Heart with 35 % of Jessica's melody", mix.base === "af_heart" && mix.melody?.from === "af_jessica" && mix.melody.share === 0.35, mix);
  const own = Float32Array.from({ length: STYLE_SIZE * 2 }, () => 1);
  const out = blendMelody(own, own.map(() => 3), 0.35);
  check("only the melody half of every row changes", out.every((x, i) => Math.abs(x - (i % 256 < 128 ? 1 : 1.7)) < 1e-6) && own.every((x) => x === 1));
  check("it speaks at Heart's pace, in American English", speedFor(lively.id) === speedFor("af_heart") && new BookSpeech([], { voice: lively.id }).accent === "us");
  check("every other voice is a plain Kokoro voice", KOKORO_VOICES.every((v) => v === lively || (voiceMix(v.id).base === v.id && !voiceMix(v.id).melody)));
}

check("Credits show the dictionaries' notices word for word, and Kokoro", DICTIONARY_NOTICE === readFileSync(path.join(__dirname, "../lib/text/speech/data/NOTICE.txt"), "utf8") && CREDITS.some((c) => /Kokoro-82M/.test(c.name) && /Apache/.test(c.licence)));

console.log("\nPDF line joining");
check('"coun-" + "try" joins', joinAcrossLine("the whole coun-", "try in") === "dehyphenate");
check("soft hyphen joins", joinAcrossLine("the whole coun­", "try in") === "dehyphenate");
check("Unicode hyphen joins", joinAcrossLine("the whole coun‐", "try in") === "dehyphenate");
check('"self-" keeps its hyphen', joinAcrossLine("a self-", "aware man") === "none");
check("ordinary line break gets a space", joinAcrossLine("the whole", "country") === "space");

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
}

void main();
