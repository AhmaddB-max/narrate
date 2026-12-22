/**
 * Words spelled alike but said differently: "a lead pipe" / "lead the way",
 * "they read it yesterday" / "read it now", "a bow and arrow" / "bow down".
 *
 * Each word has a small classifier over its neighbours and their parts of
 * speech, trained on Google's Wikipedia homograph data (Gorman et al. 2018,
 * Apache-2.0) and on public-domain novels. Words without one simply use the
 * part of speech the tagger found, as misaki does.
 */
import { parentTag } from "./lexicon";

/** Readings the dictionary lacks: word → reading → [American, British]. The others are the dictionary's own. */
export const READINGS: Record<string, Record<string, readonly [string, string]>> = {
  aged: { ADJ: ["ˈAʤᵻd", "ˈAʤɪd"], VERB: ["ˈAʤd", "ˈAʤd"] },
  august: { ADJ: ["ɔɡˈʌst", "ɔːɡˈʌst"], MONTH: ["ˈɔɡəst", "ˈɔːɡəst"], NAME: ["ˈWɡʊst", "ˈWɡʊst"] },
  bass: { MUSIC: ["bˈAs", "bˈAs"], FISH: ["bˈæs", "bˈas"] },
  blessed: { ADJ: ["blˈɛsᵻd", "blˈɛsɪd"], VERB: ["blˈɛst", "blˈɛst"] },
  bologna: { GEO: ["bəlˈOnjə", "bəlˈɒnjə"], FOOD: ["bəlˈOni", "bəlˈQni"] },
  bow: { KNOT: ["bˈO", "bˈQ"], SHIP: ["bˈW", "bˈW"] },
  bows: { KNOT: ["bˈOz", "bˈQz"], SHIP: ["bˈWz", "bˈWz"] },
  celtic: { SPORT: ["sˈɛltɪk", "sˈɛltɪk"], NOUN: ["kˈɛltɪk", "kˈɛltɪk"] },
  dove: { BIRD: ["dˈʌv", "dˈʌv"], VERB: ["dˈOv", "dˈQv"] },
  beloved: { ADJ: ["bəlˈʌvᵻd", "bɪlˈʌvɪd"], VERB: ["bəlˈʌvd", "bɪlˈʌvd"] },
  frequent: { ADJ: ["fɹˈikwənt", "fɹˈiːkwənt"], VERB: ["fɹikwˈɛnt", "fɹɪkwˈɛnt"] },
  incense: { NOUN: ["ˈɪnsˌɛns", "ˈɪnsɛns"], VERB: ["ɪnsˈɛns", "ɪnsˈɛns"] },
  export: { NOUN: ["ˈɛkspˌɔɹt", "ˈɛkspɔːt"], VERB: ["ɪkspˈɔɹt", "ɪkspˈɔːt"] },
  exports: { NOUN: ["ˈɛkspˌɔɹts", "ˈɛkspɔːts"], VERB: ["ɪkspˈɔɹts", "ɪkspˈɔːts"] },
  expose: { NOUN: ["ˌɛkspOzˈA", "ɛkspˈQzA"], VERB: ["ɪkspˈOz", "ɪkspˈQz"] },
  impact: { NOUN: ["ˈɪmpˌækt", "ˈɪmpakt"], VERB: ["ɪmpˈækt", "ɪmpˈakt"] },
  increment: { NOUN: ["ˈɪŋkɹəmənt", "ˈɪŋkɹɪmənt"], VERB: ["ˈɪŋkɹəmˌɛnt", "ˈɪŋkɹɪmˌɛnt"] },
  instrument: { NOUN: ["ˈɪnstɹəmənt", "ˈɪnstɹəmənt"], VERB: ["ˈɪnstɹəmˌɛnt", "ˈɪnstɹəmˌɛnt"] },
  intimate: { ADJ: ["ˈɪntəmət", "ˈɪntɪmət"], VERB: ["ˈɪntəmˌAt", "ˈɪntɪmˌAt"] },
  invalid: { ADJ: ["ɪnvˈælɪd", "ɪnvˈalɪd"], NOUN: ["ˈɪnvələd", "ˈɪnvəlɪd"] },
  invalids: { NOUN: ["ˈɪnvələdz", "ˈɪnvəlɪdz"] },
  jesus: { ES: ["hAsˈus", "hAsˈuːs"], NOUN: ["ʤˈizəs", "ʤˈiːzəs"] },
  job: { BIBLE: ["ʤˈOb", "ʤˈQb"], NOUN: ["ʤˈɑb", "ʤˈɒb"] },
  lead: { METAL: ["lˈɛd", "lˈɛd"], VERB: ["lˈid", "lˈiːd"] },
  learned: { ADJ: ["lˈɜɹnᵻd", "lˈɜːnɪd"], VERB: ["lˈɜɹnd", "lˈɜːnd"] },
  mate: { FOREIGN: ["mˈɑtA", "mˈatA"], NOUN: ["mˈAt", "mˈAt"] },
  minute: { ADJ: ["mInˈut", "mInjˈuːt"], NOUN: ["mˈɪnət", "mˈɪnɪt"] },
  mobile: { ADJ: ["mˈObᵊl", "mˈQbIl"], GEO: ["mObˈil", "mQbˈiːl"], ART: ["mˈObˌil", "mˈQbIl"] },
  moped: { NOUN: ["mˈOpˌɛd", "mˈQpɛd"], VERB: ["mˈOpt", "mˈQpt"] },
  mouth: { NOUN: ["mˈWθ", "mˈWθ"], VERB: ["mˈWð", "mˈWð"] },
  nestle: { NAME: ["nˈɛsli", "nˈɛsli"], VERB: ["nˈɛsᵊl", "nˈɛsᵊl"] },
  pasty: { ADJ: ["pˈAsti", "pˈAsti"], NOUN: ["pˈæsti", "pˈasti"] },
  perfume: { NOUN: ["pˈɜɹfjˌum", "pˈɜːfjuːm"], VERB: ["pəɹfjˈum", "pəfjˈuːm"] },
  polish: { GEO: ["pˈOlɪʃ", "pˈQlɪʃ"], NOUN: ["pˈɑlɪʃ", "pˈɒlɪʃ"] },
  protest: { NOUN: ["pɹˈOtˌɛst", "pɹˈQtɛst"], VERB: ["pɹətˈɛst", "pɹətˈɛst"] },
  protests: { NOUN: ["pɹˈOtˌɛsts", "pɹˈQtɛsts"], VERB: ["pɹətˈɛsts", "pɹətˈɛsts"] },
  ravel: { NAME: ["ɹəvˈɛl", "ɹavˈɛl"], VERB: ["ɹˈævᵊl", "ɹˈavᵊl"] },
  reading: { GEO: ["ɹˈɛdɪŋ", "ɹˈɛdɪŋ"], NOUN: ["ɹˈidɪŋ", "ɹˈiːdɪŋ"] },
  recount: { NOUN: ["ɹˈikˌWnt", "ɹˈiːkWnt"], VERB: ["ɹɪkˈWnt", "ɹɪkˈWnt"] },
  resume: { NOUN: ["ɹˈɛzəmˌA", "ɹˈɛzjuːmA"], VERB: ["ɹəzˈum", "ɹɪzjˈuːm"] },
  rodeo: { GEO: ["ɹOdˈAO", "ɹQdˈAQ"], NOUN: ["ɹˈOdiˌO", "ɹˈQdɪQ"] },
  row: { LINE: ["ɹˈO", "ɹˈQ"], FIGHT: ["ɹˈW", "ɹˈW"] },
  rows: { LINE: ["ɹˈOz", "ɹˈQz"], FIGHT: ["ɹˈWz", "ɹˈWz"] },
  sake: { JP: ["sˈɑki", "sˈɑːki"], NOUN: ["sˈAk", "sˈAk"] },
  sow: { PIG: ["sˈW", "sˈW"], VERB: ["sˈO", "sˈQ"] },
  sows: { PIG: ["sˈWz", "sˈWz"], VERB: ["sˈOz", "sˈQz"] },
  tear: { NOUN: ["tˈɪɹ", "tˈɪə"], VERB: ["tˈɛɹ", "tˈɛː"] },
  tears: { NOUN: ["tˈɪɹz", "tˈɪəz"], VERB: ["tˈɛɹz", "tˈɛːz"] },
  wound: { NOUN: ["wˈund", "wˈuːnd"], VERB: ["wˈWnd", "wˈWnd"] },
  slough: { BOG: ["slˈW", "slˈW"], VERB: ["slˈʌf", "slˈʌf"] },
  resent: { VERB: ["ɹəzˈɛnt", "ɹɪzˈɛnt"] },
};

/** What a classifier looks at. `t` holds the sentence's tokens in lower case, `tags` their parts of speech. */
export function contextFeatures(t: readonly string[], raw: readonly string[], tags: readonly string[], i: number): string[] {
  const at = (k: number) => (k < 0 ? "<s>" : k >= t.length ? "</s>" : t[k]);
  const tag = (k: number) => (k < 0 ? "<s>" : k >= t.length ? "</s>" : tags[k]);
  const first = i === 0 || /^[“”.!?…:"(—]$/.test(t[i - 1]);
  const cap = /^\p{Lu}/u.test(raw[i]);
  const parent = parentTag(tags[i]);
  const f = [
    "#",
    "=" + tags[i],
    "/" + parent,
    "c" + (cap ? (first ? "1" : "2") : "0"),
    "a" + tag(i - 1),
    "b" + tag(i + 1),
    "A" + tag(i - 2),
    "B" + tag(i + 2),
    "t" + tag(i - 1) + " " + tag(i + 1),
    "j" + parent + " " + tag(i - 1),
    "k" + parent + " " + tag(i + 1),
    "p" + at(i - 1),
    "n" + at(i + 1),
    "P" + at(i - 2),
    "N" + at(i + 2),
    "l" + at(i - 2) + " " + at(i - 1),
    "r" + at(i + 1) + " " + at(i + 2),
  ];
  // Topic words nearby: "guitar" near "bass", "ship" near "bow".
  const seen = new Set<string>();
  for (let k = Math.max(0, i - 12); k < Math.min(t.length, i + 13); k++) {
    if (k === i || t[k].length < 4 || seen.has(t[k])) continue;
    seen.add(t[k]);
    f.push("w" + t[k].replace(/(?<=...)(?:ing|ed|es|s)$/, ""));
  }
  return f;
}

const PROPER = /^(GEO|NAME|BIBLE|MONTH|ES|SPORT)$/;

interface Model {
  labels: string[];
  weights: Map<string, number[]>;
  /** Uses the noun/verb weights common to all such words. */
  shared: boolean;
}

export class Homographs {
  private readonly models = new Map<string, Model>();
  private readonly raw = new Map<string, string>();

  /** Data: one line per word: word<TAB>labels<TAB>feature<SPACE-FREE>weights… */
  constructor(data: string) {
    for (const line of data.split("\n")) {
      const cut = line.indexOf("\t");
      if (cut > 0) this.raw.set(line.slice(0, cut), line.slice(cut + 1));
    }
  }

  has(word: string): boolean {
    return this.raw.has(word);
  }

  private model(word: string): Model {
    let model = this.models.get(word);
    if (!model) {
      const [labels, ...rest] = (this.raw.get(word) ?? "- +").split("\t");
      const shared = labels[0] === "*";
      model = { labels: (shared ? labels.slice(1) : labels).split(" "), weights: new Map<string, number[]>(), shared };
      const n = model.labels.length === 2 ? 1 : model.labels.length;
      for (const e of rest) model.weights.set(e.slice(n), [...e.slice(0, n)].map((c) => c.charCodeAt(0) - 80));
      this.models.set(word, model);
    }
    return model;
  }

  /** The reading that fits the context. */
  choose(word: string, t: readonly string[], raw: readonly string[], tags: readonly string[], i: number): string | null {
    if (!this.raw.has(word)) return null;
    const model = this.model(word);
    const { labels, weights } = model;
    const score = labels.map(() => 0);
    // Noun/verb pairs ("*") add what all such words have in common.
    const common = model.shared ? this.model("*").weights : null;
    for (const f of contextFeatures(t, raw, tags, i)) {
      const w = weights.get(f);
      if (w) for (let k = 0; k < w.length; k++) score[k] += w[k];
      const c = common?.get(f);
      if (c) score[0] += c[0];
    }
    // Two readings share one weight: positive means the second.
    if (labels.length === 2) {
      const [no, yes] = labels;
      const best = score[0] > 0 ? yes : no;
      return PROPER.test(best) && !/^\p{Lu}/u.test(raw[i]) ? (best === yes ? no : yes) : best;
    }
    // Places and people are never written in lower case ("nail polish").
    const open = labels.map((l, k) => (PROPER.test(l) && !/^\p{Lu}/u.test(raw[i]) ? -Infinity : score[k]));
    return labels[open.indexOf(Math.max(...open))];
  }
}
