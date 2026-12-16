// Builds lib/text/pronounce/inflections.json: the pronunciations of common
// inflected words ("countries", "cities", "minutes") that the iPhone narrator's
// dictionary doesn't list.
//
// Why: the iPhone app speaks through FluidAudio's Kokoro frontend, which looks
// words up in Misaki's dictionary (us_gold + us_silver) and sends anything it
// can't find to a small neural guesser (BART). Misaki itself derives plurals,
// past tenses and -ing forms from their stems (Lexicon.stem_s / stem_ed /
// stem_ing); FluidAudio 0.18.5 only ports the possessive 's rule, so a plural
// like "countries" is guessed letter by letter. This script applies Misaki's
// own suffix rules (re-implemented here from misaki/en.py, Apache-2.0) to the
// most common English words, so the app can install the results as a custom
// lexicon before anything is spoken.
//
//   node scripts/build-pronunciations.mjs <misaki/data dir> <word list (one word per line, most common first)> [count]
//
// Used with hexgrad/misaki (misaki/data/us_gold.json, us_silver.json) and
// first20hours/google-10000-english (20k.txt).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [dataDir, listFile, countArg] = process.argv.slice(2);
if (!dataDir || !listFile) {
  console.error("usage: node scripts/build-pronunciations.mjs <misaki data dir> <word list> [count]");
  process.exit(1);
}
const COUNT = Number(countArg ?? 20000);
const gold = JSON.parse(readFileSync(path.join(dataDir, "us_gold.json"), "utf8"));
const silver = JSON.parse(readFileSync(path.join(dataDir, "us_silver.json"), "utf8"));

// misaki/en.py constants
const US_TAUS = new Set("AIOWYiuæɑəɛɪɹʊʌ");
const US_VOCAB = new Set("AIOWYbdfhijklmnpstuvwzæðŋɑɔəɛɜɡɪɹɾʃʊʌʒʤʧˈˌθᵊᵻʔ");

const known = (w) => w in gold || w in silver || (w.length === 1 && /[a-z]/.test(w));
/** Lexicon.lookup with no part-of-speech tag: the DEFAULT reading. */
function lookup(w) {
  const v = gold[w] ?? silver[w];
  if (v == null) return null;
  return typeof v === "string" ? v : v.DEFAULT;
}
function s(stem) {
  if (!stem) return null;
  const last = stem.at(-1);
  if ("ptkfθ".includes(last)) return stem + "s";
  if ("szʃʒʧʤ".includes(last)) return stem + "ᵻz";
  return stem + "z";
}
function ed(stem) {
  if (!stem) return null;
  const last = stem.at(-1);
  if ("pkfθʃsʧ".includes(last)) return stem + "t";
  if (last === "d") return stem + "ᵻd";
  if (last !== "t") return stem + "d";
  if (stem.length < 2) return stem + "ɪd";
  if (US_TAUS.has(stem.at(-2))) return stem.slice(0, -1) + "ɾᵻd";
  return stem + "ᵻd";
}
function ing(stem) {
  if (!stem) return null;
  if (stem.length > 1 && stem.at(-1) === "t" && US_TAUS.has(stem.at(-2))) return stem.slice(0, -1) + "ɾɪŋ";
  return stem + "ɪŋ";
}
function stemS(w) {
  if (w.length < 3 || !w.endsWith("s")) return null;
  let stem;
  if (!w.endsWith("ss") && known(w.slice(0, -1))) stem = w.slice(0, -1);
  else if (w.length > 4 && w.endsWith("es") && !w.endsWith("ies") && known(w.slice(0, -2))) stem = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith("ies") && known(w.slice(0, -3) + "y")) stem = w.slice(0, -3) + "y";
  else return null;
  return s(lookup(stem));
}
function stemEd(w) {
  if (w.length < 4 || !w.endsWith("d")) return null;
  let stem;
  if (!w.endsWith("dd") && known(w.slice(0, -1))) stem = w.slice(0, -1);
  else if (w.length > 4 && w.endsWith("ed") && !w.endsWith("eed") && known(w.slice(0, -2))) stem = w.slice(0, -2);
  else return null;
  return ed(lookup(stem));
}
function stemIng(w) {
  if (w.length < 5 || !w.endsWith("ing")) return null;
  let stem;
  if (w.length > 5 && known(w.slice(0, -3))) stem = w.slice(0, -3);
  else if (known(w.slice(0, -3) + "e")) stem = w.slice(0, -3) + "e";
  else if (w.length > 5 && /([bcdgklmnprstvxz])\1ing$|cking$/.test(w) && known(w.slice(0, -4))) stem = w.slice(0, -4);
  else return null;
  return ing(lookup(stem));
}

// Candidate words: the most common words themselves, plus the regular plurals
// of the most common ones (lists of common words are thin on plurals).
const list = readFileSync(listFile, "utf8")
  .split(/\r?\n/)
  .map((x) => x.trim().toLowerCase())
  .filter((x) => /^[a-z]+$/.test(x))
  .slice(0, COUNT);
const candidates = new Set(list);
for (const w of list.slice(0, Math.min(list.length, 5000))) {
  // Nouns only, roughly: skip short function words, adverbs, verb forms and words already ending in -s.
  if (w.length < 4 || /(s|ly|ing|ed)$/.test(w) || !(typeof gold[w] === "string" || typeof silver[w] === "string")) continue;
  candidates.add(w.endsWith("y") && !/[aeiou]y$/.test(w) ? w.slice(0, -1) + "ies" : /(s|x|z|ch|sh)$/.test(w) ? w + "es" : w + "s");
}

const out = {};
let derived = 0;
for (const w of [...candidates].sort()) {
  if (known(w)) continue; // the dictionary already has it
  // A custom entry also matches the capitalised word ("Phillips", "Nevis"), so leave names alone.
  const cap = w[0].toUpperCase() + w.slice(1);
  if (cap in gold || cap in silver || w.toUpperCase() in gold || w.toUpperCase() in silver) continue;
  const ps = stemS(w) ?? stemEd(w) ?? stemIng(w);
  if (!ps) continue;
  // FluidAudio applies misaki's flap step (ɾ → T) to everything it speaks.
  const ipa = ps.replace(/ɾ/g, "T");
  if (![...ps].every((c) => US_VOCAB.has(c))) continue;
  out[w] = ipa;
  derived++;
}
const file = path.resolve("lib/text/pronounce/inflections.ts");
writeFileSync(
  file,
  "// Generated by scripts/build-pronunciations.mjs from Misaki's dictionary (hexgrad/misaki, Apache-2.0). Do not edit.\n" +
    "/** Common inflected words missing from Misaki's dictionary → Misaki-style phonemes (by Misaki's own suffix rules). */\n" +
    "const INFLECTIONS: Record<string, string> = " +
    JSON.stringify(out, null, 0).replace(/","/g, '",\n  "').replace(/^\{/, "{\n  ").replace(/\}$/, ",\n}") +
    ";\nexport default INFLECTIONS;\n",
);
console.log(`${derived} inflected words written to ${path.relative(process.cwd(), file)} (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);
for (const w of ["countries", "cities", "minutes", "studies", "walked", "talking", "parties", "families", "stories", "wanted", "started"]) {
  console.log(`  ${w}: ${out[w] ?? "(in the dictionary or not derivable)"}`);
}
