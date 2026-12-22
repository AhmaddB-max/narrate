/** Checks lib/tts/speech-plan.ts: `npx tsx scripts/test-speech-plan.ts`. */
import { splitSentences } from "../lib/text/sentences";
import { phonemize } from "../lib/text/speech";
import { BookSpeech, tokenTimes, type PlanSegment } from "../lib/tts/speech-plan";
import { encodePhonemes } from "../lib/tts/timing";

let failed = 0;
const check = (name: string, ok: boolean, extra: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(extra)}`}`);
};
async function main() {
const paras = [
  "He read the letter where they live. It cost $3.50, and the well-known doctor paid. “Really?” she asked.",
  "The countries were quiet. In 1994, King Charles I was only a memory… Nobody spoke. The wind had wound itself round the house, and the old men of the village, who had seen many winters, said nothing at all about it.",
  "— * —",
  "“No.” “Yes!” He laughed.",
];
const segments: PlanSegment[] = [];
for (let c = 0; c < 6; c++) {
  segments.push({ text: `Chapter ${["I", "II", "III", "IV", "V", "VI"][c]}`, blockId: `h${c}`, isHeading: true, endsBlock: true });
  for (let k = 0; k < 14; k++) {
    const s = splitSentences(paras[k % paras.length]);
    s.forEach((text, j) => segments.push({ text, blockId: `b${c}.${k}`, isHeading: false, endsBlock: j === s.length - 1 }));
  }
}
// One word that occurs once, in the middle of the book.
const once = segments.findIndex((x, i) => i > 90 && x.text.includes("Nobody spoke"));
segments[once] = { ...segments[once], text: segments[once].text.replace("Nobody spoke", "Nobody at the vicarage spoke") };
const book = new BookSpeech(segments, { voice: "af_heart" });
check("nothing is prepared up front", !book.ready(0) && book.clips(0) === null);
await book.ensure(40);
check("only the section asked for is prepared", book.ready(40) && !book.ready(segments.length - 1));
const seen: number[] = [];
await book.ensureAll(40, (from, to) => { for (let i = from; i < to; i++) seen.push(i); });
check("every sentence is prepared exactly once", new Set(seen).size === segments.length && seen.length === segments.length, seen.length);
let silent = 0;
let bad = 0;
segments.forEach((_, i) => {
  const u = book.unit(i)!;
  const refs = book.clips(i)!;
  if (!refs.length) silent++;
  if (!refs.length !== !/[^\s;:,.!?—…"()“”ˈˌ]/.test(u.phonemes)) bad++;
  for (const r of refs) if (r.passage.sentences[r.n].index !== i) bad++;
});
check("every sentence with sound has its clips, at its own number", bad === 0 && silent > 0, { bad, silent });
const again = new BookSpeech(segments, { voice: "af_heart" });
await again.ensureAll(segments.length - 1);
check("the plan is the same from wherever it is made", segments.every((_, i) => JSON.stringify(book.clips(i)!.map((r) => r.key)) === JSON.stringify(again.clips(i)!.map((r) => r.key))));
const at = 45;
const st = book.starters(at)!;
check("a starter begins at the sentence asked for", st.length > 0 && st[0].sentences[0].index >= at && st[0].sentences[0].index < at + 3, st[0]?.sentences);
const title = segments.findIndex((s, i) => i > 0 && s.isHeading);
check("a long silence comes before a title", book.pauseAfter(title - 1) >= 1500, book.pauseAfter(title - 1));
const star = segments.findIndex((x) => x.text.includes("*"));
check("a scene break is a long pause", book.pauseAfter(star - 1) === 1600, book.pauseAfter(star - 1));
const lazy = new BookSpeech(segments, { voice: "af_heart" });
await lazy.ensure(0);
const edge = lazy.range(0)[1] - 1;
check("a pause doesn't depend on what is prepared", lazy.pauseAfter(edge) === book.pauseAfter(edge));
const fixed = new BookSpeech(segments, { voice: "af_heart", overrides: [{ word: "vicarage", say: "vick-er-idge house" }] });
await fixed.ensureAll();
const changed = segments.filter((_, i) => JSON.stringify(book.clips(i)!.map((r) => r.key)) !== JSON.stringify(fixed.clips(i)!.map((r) => r.key))).length;
check("a pronunciation fix changes only nearby clips", changed > 0 && changed <= 15, `${changed}/${segments.length} at ${once}`);
const gb = new BookSpeech(segments, { voice: "bm_george" });
await gb.ensure(0);
check("British voices get British sounds", gb.accent === "gb" && gb.unit(1)!.phonemes !== book.unit(1)!.phonemes);
check("a British respelling keeps its r before a vowel", phonemize("The vicarage.", { accent: "gb", overrides: [{ word: "vicarage", say: "vick-er-idge" }] }).phonemes === "ðə vˈɪkəɹɪʤ.", phonemize("The vicarage.", { accent: "gb", overrides: [{ word: "vicarage", say: "vick-er-idge" }] }).phonemes);
// Exact word times with made-up durations.
let words = 0;
let miss = 0;
let order = 0;
segments.forEach((s, i) => {
  const u = book.unit(i)!;
  const ids = [0, ...encodePhonemes(u.phonemes), 0];
  const t = tokenTimes(u.tokens, u.phonemes, { v: 1, sr: 24000, parts: [{ at: 0, spf: 600, ids, dur: ids.map(() => 2) }] });
  if (!t) return void miss++;
  words += t.length;
  t.forEach((w, k) => { if (w.to < w.from || (k && w.from < t[k - 1].from - 1e-9) || !s.text.slice(w.start, w.end).trim()) order++; });
});
check("every word gets its own time, in order", miss === 0 && order === 0 && words > 300, { words, miss, order });
console.log(failed ? `${failed} FAILED` : "All passed");
process.exit(failed ? 1 : 0);
}
void main();
