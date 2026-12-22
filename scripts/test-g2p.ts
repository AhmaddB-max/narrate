/**
 * Tests of the text-to-phonemes engine (lib/text/speech):  npx tsx scripts/test-g2p.ts
 * Expected sounds are misaki's symbols; "T" is the American tapped t.
 */
import { accentOf, loadSpeech, phonemize, type Accent, type PhonemizeOptions } from "../lib/text/speech/index";

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failures.push(`${name}${detail ? `\n      ${detail}` : ""}`);
}

/** The phonemes of one word of a sentence (the nth time it appears). */
function soundOf(text: string, word: string, options: PhonemizeOptions = {}, nth = 0): string {
  const r = phonemize(text, options);
  return r.tokens.filter((t) => t.isWord && t.text.replace(/[’‘]/g, "'").toLowerCase() === word.toLowerCase())[nth]?.phonemes ?? `(${word} not found)`;
}
const spokenOf = (text: string, options: PhonemizeOptions = {}): string =>
  phonemize(text, options).tokens.filter((t) => t.isWord).map((t) => t.spoken).join(" ");

// ── Heteronyms: sentence, word, American, British ("" = not checked) ───────
const HETERONYMS: [string, string, string, string?][] = [
  ["He read the letter yesterday.", "read", "ɹˈɛd", "ɹˈɛd"],
  ["Please read the letter now.", "read", "ɹˈid", "ɹˈiːd"],
  ["She had read it twice.", "read", "ɹˈɛd"],
  ["I like to read in bed.", "read", "ɹˈid"],
  ["The lead pipe burst in the cellar.", "lead", "lˈɛd", "lˈɛd"],
  ["You lead and I will follow.", "lead", "lˈid", "lˈiːd"],
  ["The bullet was made of lead.", "lead", "lˈɛd"],
  ["They live in a small house.", "live", "lˈɪv", "lˈɪv"],
  ["It was a live broadcast.", "live", "lˈIv"],
  ["Their lives were in danger.", "lives", "lˈIvz"],
  ["She lives by the sea.", "lives", "lˈɪvz"],
  ["Close the door behind you.", "close", "klˈOz", "klˈQz"],
  ["They stood close to the fire.", "close", "klˈOs", "klˈQs"],
  ["The wind howled all night.", "wind", "wˈɪnd"],
  ["He had to wind the old clock.", "wind", "wˈInd"],
  ["The wound was deep and bleeding.", "wound", "wˈund", "wˈuːnd"],
  ["She wound the scarf around her neck.", "wound", "wˈWnd"],
  ["A tear ran down her cheek.", "tear", "tˈɪɹ", "tˈɪə"],
  ["Do not tear the paper.", "tear", "tˈɛɹ", "tˈɛː"],
  ["He greeted her with a low bow.", "bow", "bˈW"],
  ["She carried a bow and arrow.", "bow", "bˈO", "bˈQ"],
  ["They sat in the front row.", "row", "ɹˈO", "ɹˈQ"],
  ["Wait a minute, please.", "minute", "mˈɪnət", "mˈɪnɪt"],
  ["We found minute traces of blood.", "minute", "mInˈut"],
  ["What is that object on the table?", "object", "ˈɑbʤəkt", "ˈɒbʤɛkt"],
  ["I object to that remark.", "object", "əbʤˈɛkt"],
  ["They will record the song tomorrow.", "record", "ɹəkˈɔɹd"],
  ["He broke the world record.", "record", "ɹˈɛkəɹd"],
  ["She gave him a birthday present.", "present", "pɹˈɛzᵊnt"],
  ["May I present my brother?", "present", "pɹizˈɛnt"],
  ["He was content with his life.", "content", "kəntˈɛnt"],
  ["The content of the box was a mystery.", "content", "kˈɑntɛnt"],
  ["Camels crossed the desert.", "desert", "dˈɛzəɹt"],
  ["He would never desert his friends.", "desert", "dəzˈɜɹt"],
  ["I refuse to go.", "refuse", "ɹəfjˈuz"],
  ["What is the use of crying?", "use", "jˈus", "jˈuːs"],
  ["You can use my pen.", "use", "jˈuz", "jˈuːz"],
  ["The house stood on a hill.", "house", "hˈWs"],
  ["Keep the two groups separate.", "separate", "sˈɛpəɹət"],
  ["We must separate the two groups.", "separate", "sˈɛpəɹˌAt"],
  ["The builder gave us an estimate.", "estimate", "ˈɛstəmət"],
  ["They estimate the cost at a million.", "estimate", "ˈɛstəmˌAt"],
  ["It was a deliberate insult.", "deliberate", "dəlˈɪbəɹət"],
  ["The jury will deliberate tomorrow.", "deliberate", "dəlˈɪbəɹˌAt"],
  ["She used to sing.", "used", "jˈust", "jˈuːst"],
  ["He used a hammer.", "used", "jˈuzd"],
  ["A dove sat on the roof.", "dove", "dˈʌv"],
  ["He made an excuse.", "excuse", "ɪkskjˈus"],
  ["Excuse me, sir.", "excuse", "ɪkskjˈuz"],
  ["The Polish army retreated.", "polish", "pˈOlɪʃ"],
  ["Polish the silver before dinner.", "polish", "pˈɑlɪʃ"],
  ["He played the bass guitar.", "bass", "bˈAs"],
  ["The increase in price was small.", "increase", "ˈɪnkɹˌis"],
  ["Prices increase every year.", "increase", "ɪnkɹˈis"],
];

// ── Normalisation: text → words read ───────────────────────────────────────
const SPOKEN: [string, string, PhonemizeOptions?][] = [
  ["In 1984 he left.", "In nineteen eighty four he left"],
  ["In 1905.", "In nineteen oh five"],
  ["By 2005.", "By two thousand five"],
  ["In 2005.", "In two thousand and five", { accent: "gb" }],
  ["In 2019.", "In twenty nineteen"],
  ["The 1920s.", "The nineteen twenties"],
  ["1,234 books", "one thousand two hundred thirty four books"],
  ["205 men", "two hundred and five men", { accent: "gb" }],
  ["$3.50", "three dollars and fifty cents"],
  ["£1.2 million", "one point two million pounds"],
  ["CHF 500", "five hundred Swiss francs"],
  ["€5", "five euros"],
  ["25%", "twenty five percent"],
  ["3.14", "three point one four"],
  ["1/2", "one half"],
  ["1½ miles", "one and a half miles"],
  ["On 4 July 1776", "On the fourth of July seventeen seventy six"],
  ["May 3, 1921", "May third nineteen twenty one"],
  ["at 3:45 p.m. today", "at three forty five PM today"],
  ["at 5:00", "at five o'clock"],
  ["pages 12–15", "pages twelve to fifteen"],
  ["1914–18", "nineteen fourteen to eighteen"],
  ["Henry VIII", "Henry the eighth"],
  ["Chapter IV", "Chapter four"],
  ["World War II", "World War two"],
  ["IV", "four", { heading: true }],
  ["You and I agree.", "You and I agree"],
  ["In this chapter I argue that", "In this chapter I argue that"],
  ["Dr. Smith of Baker St.", "doctor Smith of Baker street"],
  ["St. Paul", "saint Paul"],
  ["No. 5", "number five"],
  ["5 kg of flour", "five kilograms of flour"],
  ["20°C", "twenty degrees Celsius"],
  ["3 in the morning", "three in the morning"],
  ["J. R. R. Tolkien", "J R R Tolkien"],
  ["e.g. this", "for example this"],
  ["see pp. 5–7", "see pages five to seven"],
  ["john@example.com", "john at example dot com"],
  ["H2O", "H two O"],
  ["the 21st", "the twenty first"],
  ["Room 101", "Room one oh one"],
  ["£3 10s. 6d.", "three pounds ten shillings and sixpence"],
  ["c. 1850", "circa eighteen fifty"],
  ["M. Poirot", "monsieur Poirot"],
  ["221B Baker St., Apt. 5", "two hundred twenty one B Baker street apartment five"],
  ["the 2nd ed. of", "the second edition of"],
  ["R&D and AT&T", "R and D and AT and T"],
];

// ── Words and names: word in a carrier sentence → American, British ────────
const WORDS: [string, string, string?][] = [
  ["Goethe", "ɡˈɜɹtə", "ɡˈɜːtə"],
  ["Camus", "kæmˈu", "kamˈuː"],
  ["Chopin", "ʃˈOpæn"],
  ["Siobhan", "ʃɪvˈɔn", "ʃɪvˈɔːn"],
  ["Hermione", "həɹmˈIəni", "həmˈIəni"],
  ["Müller", "mˈʌləɹ"],
  ["naïve", "nɑˈiv"],
  ["façade", "fəsˈɑd"],
  ["résumé", "ɹAzumˈA"],
  ["café", "kæfˈA"],
  ["schedule", "skˈɛʤˌul", "ʃˈɛdjuːl"],
  ["privacy", "pɹˈIvəsi", "pɹˈɪvəsi"],
  ["advertisement", "ˈædvəɹtˌIzmənt", "ədvˈɜːtɪsmᵊnt"],
  ["water", "wˈɔTəɹ", "wˈɔːtə"],
  ["country", "kˈʌntɹi", "kˈʌntɹi"],
  ["colour", "kˈʌləɹ", "kˈʌlə"],
  ["goin'", "ɡˈOɪn", "ɡˈQɪn"],
  ["'tis", "tˈɪz"],
  ["seeketh", "sˈikəθ"],
  ["NASA", "nˈæsə"],
  ["FBI", "ˌɛfbˌiˈI"],
  ["churches", "ʧˈɜɹʧᵻz", "ʧˈɜːʧɪz"],
  ["walked", "wˈɔkt", "wˈɔːkt"],
  ["constructor", "kənstɹˈʌktəɹ", "kənstɹˈʌktə"],
  ["storing", "stˈɔɹɪŋ", "stˈɔːɹɪŋ"],
];

const VOCAB = new Set([...";:,.!?—…\"()“” AIOQWYTabcdefhijklmnopqrstuvwxyzæðŋɐɑɒɔəɛɜɡɪɹʃʊʌʒʤʧˈˌːθᵊᵻ"]);

/** Structural promises that hold for any text. */
function invariants(text: string, options: PhonemizeOptions): void {
  const r = phonemize(text, options);
  const bad = [...r.phonemes].filter((c) => !VOCAB.has(c));
  check(`vocabulary: ${text}`, bad.length === 0, bad.join(" "));
  let last = 0;
  for (const t of r.tokens) {
    check(`text slice: ${text}`, text.slice(t.start, t.end) === t.text && t.start >= last, `${t.text} at ${t.start}`);
    check(`phoneme slice: ${text}`, r.phonemes.slice(t.phonemeStart, t.phonemeEnd) === t.phonemes, `${t.text}: "${r.phonemes.slice(t.phonemeStart, t.phonemeEnd)}" vs "${t.phonemes}"`);
    last = t.start;
  }
  const covered = new Set(r.tokens.flatMap((t) => Array.from({ length: t.end - t.start }, (_, k) => t.start + k)));
  const lost = [...text.matchAll(/[\p{L}\p{N}]/gu)].filter((m) => !covered.has(m.index));
  check(`every letter belongs to a token: ${text}`, lost.length === 0, lost.map((m) => m[0]).join(""));
}

async function main(): Promise<void> {
  const t0 = performance.now();
  await loadSpeech("us");
  const loaded = performance.now() - t0;
  await loadSpeech("gb");

  for (const [text, word, us, gb] of HETERONYMS) {
    const got = soundOf(text, word);
    check(`us ${text}`, got === us, `${word}: ${got}, expected ${us}`);
    if (gb) {
      const g = soundOf(text, word, { accent: "gb" });
      check(`gb ${text}`, g === gb, `${word}: ${g}, expected ${gb}`);
    }
  }
  for (const [text, want, options] of SPOKEN) {
    const got = spokenOf(text, options);
    check(text, got === want, `${got}  ≠  ${want}`);
  }
  for (const [word, us, gb] of WORDS) {
    for (const [accent, want] of [["us", us], ["gb", gb]] as [Accent, string?][]) {
      if (!want) continue;
      const got = soundOf(`They said ${word.replace("'", "’")} again.`, word, { accent });
      check(`${accent} ${word}`, got === want, `${got}, expected ${want}`);
    }
  }

  // Little words change with their neighbours.
  check("the + vowel", phonemize("the apple").phonemes === "ði ˈæpᵊl", phonemize("the apple").phonemes);
  check("the + consonant", phonemize("the dog").phonemes === "ðə dˈɔɡ", phonemize("the dog").phonemes);
  check("to + vowel", phonemize("to eat").phonemes === "tʊ ˈit", phonemize("to eat").phonemes);
  check("strong form at a pause", phonemize("Yes, I can.").phonemes.endsWith("kˈæn."), phonemize("Yes, I can.").phonemes);

  // Foreign phrases and acronyms.
  for (const [text, want] of [
    ["C'est la vie.", "sˈA lɑ vˈi."],
    ["They vie for power.", "ðˌA vˈI fɔɹ pˈWəɹ."],
    ["vis-à-vis", "vˌizəvˈi"],
    ["Carpe diem!", "kˌɑɹpA dˈiˌɛm!"],
    ["UNESCO", "junˈɛskO"],
    ["FYI", "ˌɛfwˌIˈI"],
  ]) check(text, phonemize(text).phonemes === want, `${phonemize(text).phonemes}, expected ${want}`);

  // Your own pronunciations.
  const mine = (word: string, say: string) => soundOf(`The ${word} is here.`, word, { overrides: [{ word, say }] });
  check("respelling kun-tree", mine("country", "kun-tree") === "kˈʌntɹi", mine("country", "kun-tree"));
  check("respelling zoo-RIK", mine("Zurich", "zoo-RIK") === "zuɹˈɪk", mine("Zurich", "zoo-RIK"));
  check("respelling as a word", mine("Reading", "red-ing") === "ɹˈɛdɪŋ", mine("Reading", "red-ing"));
  check("another word", mine("lead", "led") === "lˈɛd", mine("lead", "led"));
  check("exact phonemes", mine("Arsam", "/ɑɹsˈɑm/") === "ɑɹsˈɑm", mine("Arsam", "/ɑɹsˈɑm/"));
  const owned = phonemize("Arsam's book", { overrides: [{ word: "arsam", say: "/ɑɹsˈɑm/" }] }).tokens[0];
  check("override with 's", owned.phonemes === "ɑɹsˈɑmz" && owned.source === "user", owned.phonemes);

  check("accentOf", accentOf("bf_emma") === "gb" && accentOf("af_heart") === "us");
  check("empty text", phonemize("").phonemes === "" && phonemize("").tokens.length === 0);
  check("only symbols", phonemize("* * *").phonemes === "");

  const odd = [
    "“Well,” he said—‘no’—and left…", "He paid $3.50 (or £2) on 12/25/2020 at 3:45 p.m.", "The ﬁrst of­ﬁce, naïve cafe\u0301.", "J. R. R. Tolkien’s mother-in-law; I-I can’t!", "Σωκράτης and Толстой and 東京.",
    "E = mc², H₂O, 10^6, x³ ≈ 5 ± 2.", "See www.example.com/a-b?c=d, or a.b@c.org.", "THE END OF CHAPTER XIV", "He said.12 Then [3] left.*", "#1 & 50% off!!! 🎉 wow", "1.2.3 1/0 0/5 00:00 99:99 1e9 --- ... '' \"\"", "rock ’n’ roll ’tis ’em goin’ o’ th’ boys’", "Mr. and Mrs. Dr. St. etc. e.g. i.e.",
  ];
  for (const t of odd) for (const accent of ["us", "gb"] as const) invariants(t, { accent });

  // Speed: about a 300-page book.
  const page = [...HETERONYMS.map((h) => h[0]), ...SPOKEN.map((s) => s[0])].join(" ");
  const words = page.split(/\s+/).length;
  phonemize(page);
  const t1 = performance.now();
  let n = 0;
  while (n < 90_000) {
    phonemize(page);
    n += words;
  }
  const book = performance.now() - t1;
  check("a 300-page book in under 30 s", book < 30_000, `${Math.round(book)} ms`);

  console.log(`loaded in ${loaded.toFixed(0)} ms; ${n.toLocaleString("en")} words in ${(book / 1000).toFixed(1)} s`);
  for (const f of failures) console.log(`  ✗ ${f}`);
  console.log(`${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

void main();
