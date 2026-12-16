/**
 * Pronunciation and word-timing checks. Run: npm run test:speech
 *
 * 1. Tricky everyday words: what each voice is sent (lib/text/pronounce), and
 *    for the browser voice what espeak-ng (the phonemizer kokoro-js uses) then
 *    makes of it. The iPhone voice (FluidAudio) can't run here: for it, the
 *    exact phonemes it gets from Narrate's custom dictionary are checked, and
 *    with MISAKI_DATA=<misaki/data dir> set, the rest are looked up the way
 *    FluidAudio does (custom dictionary → Misaki dictionary → "guessed").
 * 2. Word timings: sentences are phonemized with espeak-ng, given random but
 *    plausible Kokoro durations, and the alignment must find every word.
 * 3. PDF line joining ("coun-" + "try").
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { phonemize } from "phonemizer";
import { joinAcrossLine } from "../lib/pdf/clean";
import { HETERONYMS } from "../lib/text/pronounce/heteronyms";
import { nativeLexicon, speakable, type SpeechEngine } from "../lib/text/pronounce";
import { alignWords, encodePhonemes, estimateWords, phonemeWords, wordAt, type ClipTiming } from "../lib/tts/timing";

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${detail !== undefined ? `  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}

async function espeak(text: string): Promise<string> {
  return (await phonemize(text, "en-us")).join(" ");
}

async function main() {
// ── 1. Pronunciation ───────────────────────────────────────────────────────

const lexicon = await nativeLexicon();
const misakiDir = process.env.MISAKI_DATA;
const gold: Record<string, unknown> = misakiDir ? JSON.parse(readFileSync(path.join(misakiDir, "us_gold.json"), "utf8")) : {};
const silver: Record<string, unknown> = misakiDir ? JSON.parse(readFileSync(path.join(misakiDir, "us_silver.json"), "utf8")) : {};
const dictionary = (w: string) => {
  const v = gold[w] ?? silver[w] ?? gold[w.toLowerCase()] ?? silver[w.toLowerCase()];
  return v == null ? null : typeof v === "string" ? v : ((v as Record<string, string>).DEFAULT ?? null);
};
/** Roughly what FluidAudio 0.18.5 resolves each word of the spoken text to. */
function nativeSays(spoken: string): string {
  return spoken
    .replace(/[’‘]/g, "'")
    .split(/\s+/)
    .map((raw) => raw.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean)
    .map((w) => lexicon[w] ?? lexicon[w.toLowerCase()] ?? (misakiDir ? (dictionary(w) ?? `?${w}`) : w))
    .join(" ");
}

interface Case {
  text: string;
  /** Substrings expected in what each voice is sent. */
  native?: string[];
  web?: string[];
  /** Substrings expected in espeak-ng's phonemes for the web text. */
  webPhonemes?: string[];
  /** Substrings expected in the iPhone voice's phonemes (custom dictionary / Misaki). */
  nativePhonemes?: string[];
  /** The text must reach the voice unchanged. */
  same?: boolean;
}

const CASES: Case[] = [
  { text: "The country was quiet.", same: true, webPhonemes: ["kˈʌntɹi"], nativePhonemes: misakiDir ? ["kˈʌntɹi"] : [] },
  { text: "Both countries signed it.", nativePhonemes: ["kˈʌntɹiz"], webPhonemes: ["kˈʌntɹiz"] },
  { text: "Their cities grew for minutes.", nativePhonemes: ["sˈɪTiz", "mˈɪnəts"] },
  { text: "We live here now.", nativePhonemes: ["lˈɪv"], webPhonemes: ["lˈɪv"] },
  { text: "They watched a live concert.", same: true, webPhonemes: ["lˈaɪv"] },
  { text: "He read the letter twice.", web: ["He red the"], webPhonemes: ["ɹˈɛd"], nativePhonemes: ["ɹˈɛd"] },
  { text: "Please read it aloud.", same: true, webPhonemes: ["ɹˈiːd"] },
  { text: "She had read every page.", web: ["had red"], nativePhonemes: ["ɹˈɛd"] },
  { text: "Please close the door.", web: ["cloze the"], webPhonemes: ["klˈoʊz"], nativePhonemes: ["klˈOz"] },
  { text: "The house was close to the sea.", same: true, webPhonemes: ["klˈoʊs"] },
  { text: "The lead pipe was heavy.", web: ["led pipe"], webPhonemes: ["lˈɛd"], nativePhonemes: ["lˈɛd"] },
  { text: "She will lead the team.", same: true, webPhonemes: ["lˈiːd"] },
  { text: "I used to swim every day.", web: ["yoost to"], webPhonemes: ["jˈuːst"], nativePhonemes: ["jˈust"] },
  { text: "It was used to make bread.", same: true },
  { text: "The use of force was rare.", nativePhonemes: ["jˈus"], webPhonemes: ["jˈuːs"] },
  { text: "We use it daily.", same: true },
  { text: "The road wound through the hills.", web: ["wownd through"], webPhonemes: ["wˈaʊnd"], nativePhonemes: ["wˈWnd"] },
  { text: "A minute detail caught her eye.", web: ["my-noot detail"], nativePhonemes: ["mInˈut"] },
  { text: "They plan to record the album.", nativePhonemes: ["ɹəkˈɔɹd"], webPhonemes: ["ɹᵻkˈoːɹd"] },
  { text: "From past to present.", same: true },
  { text: "The content of the book.", nativePhonemes: ["kˈɑntɛnt"] },
  { text: "She was content with that.", same: true },
  { text: "Chapter IV", native: ["Chapter four"], web: ["Chapter four"], webPhonemes: ["fˈoːɹ"] },
  { text: "Henry VIII had six wives.", native: ["Henry the eighth"], webPhonemes: ["ˈeɪtθ"] },
  { text: "I think, therefore I am.", same: true },
  { text: "Some fruits, e.g. apples, keep well.", native: ["for example apples"], web: ["for example apples"] },
  { text: "Bring tools, i.e., hammers.", native: ["that is, hammers"] },
  { text: "Pens, paper, etc.", native: ["et cetera."] },
  { text: "See Fig. 3 and pp. 12–14.", native: ["Figure 3", "pages 12–14"] },
  { text: "Dr. Smith arrived.", same: true },
  { text: "Grant, P. (2004).", same: true },
  { text: "It cost $5.50 in 1990.", same: true },
  { text: "On 3 March 2021 at 10:30 we left.", same: true },
  { text: "It’s the country’s best.", same: true, webPhonemes: ["kˈʌntɹiz"] },
  { text: "The ﬁrst oﬃce was coun­try-wide.", native: ["first office was country-wide"] },
  { text: "ᴛʜᴇ ᴄᴏᴜɴᴛʀʏ", native: ["the country"] },
  { text: "Rock & roll.", native: ["Rock and roll."] },
];

console.log("Pronunciation");
for (const c of CASES) {
  const n = speakable(c.text, "native");
  const w = speakable(c.text, "web");
  const webPh = await espeak(w.spoken);
  const natPh = nativeSays(n.spoken);
  const problems: string[] = [];
  const has = (hay: string, needles: string[] | undefined, label: string) => {
    for (const x of needles ?? []) if (!hay.includes(x)) problems.push(`${label} lacks "${x}"`);
  };
  if (c.same) {
    if (w.spoken !== c.text.replace(/­/g, "")) problems.push(`web text changed: ${w.spoken}`);
    if (n.spoken !== c.text && !/zqx/.test(n.spoken) && !c.nativePhonemes?.length) problems.push(`native text changed: ${n.spoken}`);
  }
  has(n.spoken, c.native, "native text");
  has(w.spoken, c.web, "web text");
  has(webPh, c.webPhonemes, "espeak");
  has(natPh, c.nativePhonemes, "iPhone phonemes");
  check(c.text, problems.length === 0, problems.length ? problems.join("; ") : `web "${w.spoken}" → ${webPh}  |  iPhone "${n.spoken}"`);
}

// Every heteronym token the iPhone voice can be sent is defined in its dictionary.
const tokens = new Set<string>();
for (const c of CASES) for (const m of speakable(c.text, "native").spoken.matchAll(/zqx[a-z]+/g)) tokens.add(m[0]);
check("every reading token is in the iPhone dictionary", [...tokens].every((t) => t in lexicon), [...tokens]);
const vocab = new Set("AIOWYbdfhijklmnpstuvwzæðŋɑɔəɛɜɡɪɹɾʃʊʌʒʤʧˈˌθᵊᵻʔT");
check(
  "the iPhone dictionary only uses phonemes Kokoro knows",
  Object.values(lexicon).every((ipa) => [...ipa].every((ch) => vocab.has(ch))),
  `${Object.keys(lexicon).length} entries, ${Object.keys(HETERONYMS).length} heteronyms`,
);
check("the user's own pronunciation wins", speakable("The country was quiet.", "native", [{ word: "country", say: "kun-tree" }]).spoken === "The kun-tree was quiet.");
check("…and follows the possessive", speakable("The Country’s flag.", "web", [{ word: "country", say: "kun-tree" }]).spoken === "The kun-tree's flag.");

// ── 2. Word timings ────────────────────────────────────────────────────────

console.log("\nWord timings");
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

/** Build Kokoro-like timing for `phonemes` (BOS, tokens, EOS) and remember each spoken word's true span. */
function fakeTiming(phonemes: string, trimSamples: number): { timing: ClipTiming; truth: Array<[number, number]> } {
  const ids = [0, ...encodePhonemes(phonemes), 0];
  const dur = ids.map((id, i) => (i === 0 ? 8 : id === 0 ? 6 : id === 16 ? 1 + Math.round(rand()) : id <= 15 ? 6 + Math.round(rand() * 6) : 2 + Math.round(rand() * 4)));
  const timing: ClipTiming = { v: 1, sr: 24000, parts: [{ at: -trimSamples, spf: 600, ids, dur }] };
  const truth = phonemeWords(timing).map((w) => [w.start, w.end] as [number, number]);
  return { timing, truth };
}

const SENTENCES = [
  "The lighthouse keeper watched over a quiet harbor where boats returned each evening.",
  "In 1990, the country of the north spent $5.50 on each of the 12 lamps, e.g. the brass ones.",
  "“Stop!” she said — and then, after a long pause, she laughed at the whole idea.",
  "Chapter IV: Henry VIII and the FBI met at 10:30 to discuss it.",
  "He read the letter, closed the door, and walked out into the cold night air.",
];
let totalWords = 0;
let wrong = 0;
for (const sentence of SENTENCES) {
  const s = speakable(sentence, "web");
  // Phonemize word by word so the true owner of every spoken word is known, then merge a few
  // short function words the way espeak does in running text ("ʌvðə").
  const perWord = await Promise.all(s.words.map((w) => (w.spoken ? espeak(w.spoken) : Promise.resolve(""))));
  const groups: Array<{ ph: string; owner: number }> = [];
  perWord.forEach((ph, k) => {
    for (const part of ph.split(/\s+/).filter(Boolean)) groups.push({ ph: part, owner: k });
  });
  for (let g = 0; g < groups.length - 1; g++) {
    if (groups[g].ph.length <= 3 && groups[g + 1].owner !== groups[g].owner && rand() < 0.5) {
      groups[g + 1] = { ph: groups[g].ph + groups[g + 1].ph, owner: -1 }; // merged: either owner is fine
      groups.splice(g, 1);
    }
  }
  const phonemes = groups.map((g) => g.ph).join(" ");
  const { timing, truth } = fakeTiming(phonemes, 3000);
  const spoken = phonemeWords(timing);
  const aligned = alignWords(s.words, spoken);
  if (!aligned) {
    check(`alignment: ${sentence.slice(0, 40)}…`, false, "no alignment");
    continue;
  }
  // A page word is right if the word lit at its middle is that word (or a merged neighbour).
  let bad = 0;
  s.words.forEach((w, k) => {
    if (!w.spoken) return;
    totalWords++;
    const mine = groups.map((g, gi) => (g.owner === k ? gi : -1)).filter((gi) => gi >= 0);
    const span = mine.length ? [truth[mine[0]][0], truth[mine[mine.length - 1]][1]] : null;
    if (!span) return; // merged into a neighbour: no ground truth
    const lit = wordAt(aligned, (span[0] + span[1]) / 2, 0);
    if (lit !== k) bad++;
  });
  wrong += bad;
  check(`alignment: ${sentence.slice(0, 48)}…`, bad <= 1, `${s.words.length} words, ${spoken.length} spoken words, ${bad} wrong`);
}
check("overall word accuracy ≥ 95%", wrong / Math.max(1, totalWords) <= 0.05, `${totalWords - wrong}/${totalWords}`);

{
  const s = speakable("A short sentence, with a pause.", "web");
  const est = estimateWords(s.display, s.words, 2.0);
  check("estimate covers the clip in order", est.length === s.words.length && est.every((x, i) => i === 0 || x.t0 >= est[i - 1].t1), est.map((x) => x.t0.toFixed(2)));
  check("estimate leaves a pause after a comma", est[3].t0 - est[2].t1 > est[1].t0 - est[0].t1, { afterComma: (est[3].t0 - est[2].t1).toFixed(3), plain: (est[1].t0 - est[0].t1).toFixed(3) });
  check("no word before the speech starts", wordAt(est, 0, 0) === -1 && wordAt(est, 0.1) === 0);
}

// ── 3. PDF line joining ────────────────────────────────────────────────────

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
