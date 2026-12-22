/**
 * Page text → the words a narrator would say, each tied to its place on the page.
 *
 * A single left-to-right scan: at every position the first rule that matches
 * wins, from the most specific (URLs, dates, money) to plain words and
 * punctuation. Nothing is rewritten in place, so positions never drift.
 */
import { cardinal, decimal, digits, fraction, number, ordinal, pluralLast, romanValue, year } from "./numbers";
import { isMark, type Accent, type Item, type Word } from "./types";

// ── Clean text with a map back to the original ─────────────────────────────

const SMALL_CAPS = "ᴀaʙbᴄcᴅdᴇeꜰfɢgʜhɪiᴊjᴋkʟlᴍmɴnᴏoᴘpꞯqʀrꜱsᴛtᴜuᴠvᴡwʏyᴢz";
const SUPER = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const SUB = "₀₁₂₃₄₅₆₇₈₉";

export interface Clean {
  text: string;
  /** Index in the original of each cleaned character, plus the end. */
  map: number[];
}

/** Undo PDF artefacts (soft hyphens, ligatures, small capitals, odd spaces and hyphens), keeping character positions. */
export function clean(original: string): Clean {
  let text = "";
  const map: number[] = [];
  const put = (s: string, at: number) => {
    for (let i = 0; i < s.length; i++) map.push(at);
    text += s;
  };
  for (let i = 0; i < original.length; i++) {
    const c = original[i];
    const code = c.charCodeAt(0);
    if (code < 0x80) {
      put(code < 32 ? " " : c === "`" ? "'" : c, i);
      continue;
    }
    if (/[\u00ad\u200b-\u200f\u2060\ufeff\ufe0e\ufe0f]/.test(c)) continue;
    if (/[\u0300-\u036f]/.test(c) && text) {
      // A separate combining accent: join it to its letter.
      const joined = (text[text.length - 1] + c).normalize("NFC");
      if (joined.length === 1) text = text.slice(0, -1) + joined;
      continue;
    }
    const small = SMALL_CAPS.indexOf(c);
    if (/\s/.test(c)) put(" ", i);
    else if (c === "‐" || c === "‑" || c === "⁃") put("-", i);
    else if (c === "―" || c === "⸺" || c === "⸻") put("—", i);
    else if (c === "ʼ" || c === "ʹ") put("’", i);
    else if ("‘’“”…–—−′¼½¾⅐⅑⅒⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞".includes(c) || SUPER.includes(c) || SUB.includes(c)) put(c, i);
    else if (small >= 0 && small % 2 === 0) put(SMALL_CAPS[small + 1], i);
    else if (code >= 0xd800 && code < 0xdc00) {
      // Emoji and mathematical alphabets (𝐀, 𝑥).
      const pair = original.slice(i, i + 2);
      const n = pair.normalize("NFKC");
      put(n === pair ? " " : n, i);
      i++;
    } else put(c.normalize("NFKC"), i);
  }
  map.push(original.length);
  return { text, map };
}

// ── Tables ─────────────────────────────────────────────────────────────────

/** Keyed by words of the text, so without JavaScript's own "constructor" and friends. */
const table = (o: Record<string, string>): Record<string, string> => Object.assign(Object.create(null) as Record<string, string>, o);

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_ABBR = table({ jan: "January", feb: "February", mar: "March", apr: "April", jun: "June", jul: "July", aug: "August", sep: "September", sept: "September", oct: "October", nov: "November", dec: "December" });
const MONTH_RE = "(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\\b|(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\b\\.?)";
const DAY_ABBR = table({ mon: "Monday", tue: "Tuesday", tues: "Tuesday", wed: "Wednesday", thu: "Thursday", thur: "Thursday", thurs: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" });

type Unit = readonly [one: string, many: string];
const U = (one: string, many = pluralLast(one.split(" ")).join(" ")): Unit => [one, many];
/** Unit symbols after a number. Case matters where it changes the meaning. */
const UNITS: Record<string, Unit> = {
  km: U("kilometer"), m: U("meter"), cm: U("centimeter"), mm: U("millimeter"), nm: U("nanometer"), "μm": U("micrometer"),
  mi: U("mile"), ft: U("foot", "feet"), yd: U("yard"), yds: U("yard"), in: U("inch", "inches"), "km²": U("square kilometer"), "m²": U("square meter"), "cm²": U("square centimeter"),
  "m³": U("cubic meter"), "cm³": U("cubic centimeter"), kg: U("kilogram"), g: U("gram"), mg: U("milligram"), "μg": U("microgram"),
  lb: U("pound"), lbs: U("pound"), oz: U("ounce"), l: U("liter"), L: U("liter"), ml: U("milliliter"), mL: U("milliliter"), dl: U("deciliter"), cl: U("centiliter"), gal: U("gallon"),
  "km/h": U("kilometer per hour", "kilometers per hour"), kph: U("kilometer per hour", "kilometers per hour"), kmh: U("kilometer per hour", "kilometers per hour"), mph: U("mile per hour", "miles per hour"),
  "m/s": U("meter per second", "meters per second"), "km/s": U("kilometer per second", "kilometers per second"), "ft/s": U("foot per second", "feet per second"), "m/s²": U("meter per second squared", "meters per second squared"),
  "°C": U("degree Celsius", "degrees Celsius"), "°F": U("degree Fahrenheit", "degrees Fahrenheit"), "° C": U("degree Celsius", "degrees Celsius"), "° F": U("degree Fahrenheit", "degrees Fahrenheit"), "°": U("degree"), K: U("kelvin", "kelvin"),
  kB: U("kilobyte"), KB: U("kilobyte"), MB: U("megabyte"), GB: U("gigabyte"), TB: U("terabyte"), Mbps: U("megabit per second", "megabits per second"), Gbps: U("gigabit per second", "gigabits per second"),
  Hz: U("hertz", "hertz"), kHz: U("kilohertz", "kilohertz"), MHz: U("megahertz", "megahertz"), GHz: U("gigahertz", "gigahertz"),
  W: U("watt"), kW: U("kilowatt"), MW: U("megawatt"), GW: U("gigawatt"), kWh: U("kilowatt hour"), MWh: U("megawatt hour"), V: U("volt"), kV: U("kilovolt"), mV: U("millivolt"), A: U("amp"), mA: U("milliamp"),
  J: U("joule"), kJ: U("kilojoule"), kcal: U("kilocalorie"), cal: U("calorie"), N: U("newton"), kPa: U("kilopascal"), hPa: U("hectopascal"), bar: U("bar"), psi: U("PSI", "PSI"), dB: U("decibel"),
  hr: U("hour"), hrs: U("hour"), h: U("hour"), min: U("minute"), mins: U("minute"), sec: U("second"), secs: U("second"), s: U("second"), ms: U("millisecond"), ha: U("hectare"), mol: U("mole"), hp: U("horsepower", "horsepower"), rpm: U("RPM", "RPM"), ppm: U("part per million", "parts per million"),
};
/** Letters that are also words, so a space before them needs a clear boundary after. */
const RISKY_UNITS = new Set(["m", "in", "l", "L", "g", "s", "h", "A", "K", "V", "W", "J", "N", "bar", "cal", "ha", "min", "sec", "gal", "mol"]);
const UNIT_KEYS = Object.keys(UNITS).sort((a, b) => b.length - a.length).map((k) => k.replace(/\//g, "\\/")).join("|");
const UNIT_AFTER = new RegExp(`(\\s?)(${UNIT_KEYS})(?![\\p{L}\\d²³/])(\\.(?=\\s[\\p{Ll}(]|,|;))?`, "uy");

const CURRENCY: Record<string, { one: string; many: string; sub?: Unit }> = {
  $: { one: "dollar", many: "dollars", sub: U("cent") },
  US$: { one: "US dollar", many: "US dollars", sub: U("cent") },
  USD: { one: "US dollar", many: "US dollars", sub: U("cent") },
  "£": { one: "pound", many: "pounds", sub: ["penny", "pence"] },
  GBP: { one: "pound", many: "pounds", sub: ["penny", "pence"] },
  "€": { one: "euro", many: "euros", sub: U("cent") },
  EUR: { one: "euro", many: "euros", sub: U("cent") },
  CHF: { one: "Swiss franc", many: "Swiss francs", sub: ["centime", "centimes"] },
  SFr: { one: "Swiss franc", many: "Swiss francs", sub: ["centime", "centimes"] },
  "¥": { one: "yen", many: "yen" },
  JPY: { one: "yen", many: "yen" },
  "₹": { one: "rupee", many: "rupees" },
  "₽": { one: "ruble", many: "rubles" },
  "₩": { one: "won", many: "won" },
  A$: { one: "Australian dollar", many: "Australian dollars", sub: U("cent") },
  C$: { one: "Canadian dollar", many: "Canadian dollars", sub: U("cent") },
};
const CUR = "(?:US\\$|A\\$|C\\$|[$£€¥₹₽₩]|(?:CHF|SFr|USD|EUR|GBP|JPY)\\b\\.?)";
const SCALE: Record<string, string> = { k: "thousand", K: "thousand", m: "million", M: "million", mn: "million", bn: "billion", b: "billion", B: "billion", tn: "trillion", thousand: "thousand", million: "million", billion: "billion", trillion: "trillion", hundred: "hundred" };

/** Abbreviations written with a full stop → what is read. */
const ABBR = table({
  mr: "mister", mrs: "Mrs", ms: "miz", dr: "doctor", prof: "professor", messrs: "messers", mme: "madame", mmes: "mesdames", mlle: "mademoiselle", rev: "reverend", hon: "honorable", gen: "general", col: "colonel",
  capt: "captain", cpt: "captain", cmdr: "commander", lt: "lieutenant", sgt: "sergeant", cpl: "corporal", maj: "major", adm: "admiral", gov: "governor", sen: "senator", rep: "representative", pres: "president", insp: "inspector", supt: "superintendent",
  sr: "senior", jr: "junior", esq: "esquire", bros: "brothers", etc: "etc", vs: "versus", "e.g": "for example", eg: "for example", "i.e": "that is", ie: "that is", cf: "compare", viz: "namely", ca: "circa", approx: "approximately", dept: "department",
  inc: "incorporated", ltd: "limited", co: "company", corp: "corporation", est: "established", govt: "government", assn: "association", al: "al", ibid: "ibid", ave: "avenue", blvd: "boulevard", rd: "road", mt: "mount", ft: "fort", univ: "university", misc: "miscellaneous", min: "minimum", max: "maximum", tel: "telephone", ext: "extension", anon: "anonymous", repr: "reprinted",
});
/** Something always follows, so the stop never ends the sentence. */
const TITLES = new Set(["mr", "mrs", "ms", "dr", "prof", "messrs", "mme", "mmes", "mlle", "rev", "hon", "gen", "col", "capt", "cpt", "cmdr", "lt", "sgt", "cpl", "maj", "adm", "gov", "sen", "rep", "pres", "insp", "supt", "mt", "ft"]);
const CONNECTORS = new Set(["e.g", "eg", "i.e", "ie", "cf", "viz", "vs", "ca"]);
/** Only when a capitalised name follows. */
const NEEDS_NAME = new Set(["hon", "gen", "col", "maj", "adm", "sen", "rep", "pres", "gov", "mt", "ft", "rev", "insp", "supt", "ms", "cpl", "cpt"]);
/** Also ordinary words, so the stop must clearly not end the sentence (or follow a company name). */
const ONLY_MID = new Set(["co", "inc", "min", "max", "al", "est", "ave", "ext", "rd", "ca", "tel"]);
const NO_DOT_OK = new Set(["mr", "mrs", "ms", "dr", "vs", "etc", "jr", "sr", "mme", "mlle", "messrs", "sgt", "capt", "ltd", "govt", "dept", "approx", "blvd", "lt", "prof", "viz", "cmdr", "cf", "bros"]);
/** Before a number: "p. 5", "Fig. 3", "No. 7". */
const BEFORE_NUMBER = table({
  p: "page", pp: "pages", pg: "page", no: "number", nos: "numbers", nr: "number", vol: "volume", vols: "volumes", ch: "chapter", chap: "chapter", chaps: "chapters", chs: "chapters", fig: "figure", figs: "figures", sec: "section", secs: "sections", sect: "section", art: "article", eq: "equation", eqs: "equations", tab: "table", pt: "part", pts: "parts", bk: "book", ver: "version", v: "version", app: "appendix",
  op: "opus", l: "line", ll: "lines", n: "note", nn: "notes", fn: "footnote", apt: "apartment", ste: "suite", rm: "room", tel: "telephone", ext: "extension", hwy: "highway", rte: "route", cols: "columns", para: "paragraph", ex: "example",
});
/** Before a year: "c. 1850", "b. 1850", "d. 1900". */
const BEFORE_YEAR = table({ c: "circa", ca: "circa", b: "born", d: "died", fl: "flourished", r: "reigned", est: "established", m: "married" });

const NUMBERED = new Set("chapter part book volume act scene section appendix phase article title lesson unit canto stage level round psalm page pages figure table plate class type war wars series chapters books parts volumes acts sections apollo saturn gemini rocky bowl mark olympiad schedule category factor grade group division corps exhibit case letter sonnet ode fragment note number vatican panzer dynasty step episode season version windows scenes cantos stanza verse sura epistle nerve nerves titan".split(" "));
const REGNAL = new Set("henry edward george louis charles james william richard elizabeth mary john pius leo gregory benedict innocent clement alexander peter catherine frederick philip ferdinand napoleon constantine ptolemy ramesses rameses ramses victor francis paul urban boniface nicholas ivan olaf harald haakon christian gustav gustavus otto ludwig wilhelm friedrich rudolf rudolph albert leopold david robert malcolm alfonso juan felipe carlos pedro manuel sancho stephen anne victoria isabella joseph rama darius cyrus xerxes artaxerxes antiochus seleucus amenhotep thutmose tuthmosis seti sesostris mehmed suleiman murad selim bayezid ahmed mahmud hamid theodosius justinian valentinian basil maximilian sixtus julius adrian hadrian celestine callixtus eugene honorius lucius martin sylvester umberto emmanuel humbert baldwin casimir sigismund ladislaus wenceslaus bela andrew magnus eric erik canute carl karl franz josef emanuel jose joao afonso cosimo lorenzo shapur khosrow nebuchadnezzar tiglath sargon attalus eumenes mithridates cleopatra philippe jean henri françois alexandre guillaume margaret beatrix juliana wilhelmina humphrey hugh roger simon thomas edmund michael demetrius perseus theodore".split(" "));
/** Names where "NAME I …" is far more likely the pronoun ("Then John I saw"). */
const COMMON_NAMES = new Set("john mary william paul david robert peter michael thomas simon roger hugh andrew martin anne margaret stephen philip carl eric albert joseph christian richard henry george victor david theodore edmund lucius".split(" "));
const PRONOUN_VERB = /^(am|have|think|thought|know|knew|do|don't|didn't|can|can't|cannot|could|couldn't|will|won't|would|wouldn't|should|shall|must|might|may|saw|see|say|go|want|wanted|love|loved|feel|felt|mean|suppose|believe|hope|wish|guess|never|just|remember|need|like|liked|tell|ask|swear)$/i;
const PAIR_BEFORE = /^(room|rooms|flight|route|highway|boeing|suite|apartment|area|bus|interstate|airbus)$/i;
const YEAR_BEFORE = /^(in|by|since|until|till|from|before|after|around|circa|early|late|mid|year|during|summer|winter|spring|fall|autumn|january|february|march|april|may|june|july|august|september|october|november|december|between)$/i;

const FRACTION_CHARS: Record<string, readonly [string, string]> = { "½": ["1", "2"], "¼": ["1", "4"], "¾": ["3", "4"], "⅓": ["1", "3"], "⅔": ["2", "3"], "⅕": ["1", "5"], "⅖": ["2", "5"], "⅗": ["3", "5"], "⅘": ["4", "5"], "⅙": ["1", "6"], "⅚": ["5", "6"], "⅛": ["1", "8"], "⅜": ["3", "8"], "⅝": ["5", "8"], "⅞": ["7", "8"], "⅐": ["1", "7"], "⅑": ["1", "9"], "⅒": ["1", "10"] };
const FR = "[½¼¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞⅐⅑⅒]";

const SYMBOLS: Record<string, string> = { "&": "and", "%": "percent", "‰": "per mille", "@": "at", "+": "plus", "=": "equals", "×": "times", "÷": "divided by", "±": "plus or minus", "≈": "approximately", "≠": "is not equal to", "≤": "less than or equal to", "≥": "greater than or equal to", "∞": "infinity", "√": "square root of", "π": "pi", "Σ": "sigma", "Δ": "delta", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "ε": "epsilon", "θ": "theta", "λ": "lambda", "μ": "mu", "σ": "sigma", "τ": "tau", "φ": "phi", "χ": "chi", "ψ": "psi", "ω": "omega", "Ω": "omega", "§": "section", "¶": "paragraph", "°": "degrees", "→": "to", "∑": "sum of", "∫": "integral of", "€": "euros", "£": "pounds", $: "dollars", "¢": "cents", "№": "number", "−": "minus" };

/** Words that start with an apostrophe (so ’tis isn't an opening quote). */
const LEADING_APOS = /^'(tis|twas|twere|twill|twould|twixt|tween|til|till|em|cause|bout|round|neath|gainst|mongst|n|un|uns|ere|ow|im|ouse|tisn't|twasn't|twon't|ave|s|d|ud|ll|cept|pon|fraid|nother|coz|cos|appen|ad|as|er|is|it|eard|eaven|ell|ead|orse|undred|alf|arf|ard|igh|ome|orrible|spose|scuse|tude|roid|e|m|t|re|ve)(?![\p{L}])/iu;
/** The ones safe to assume when the mark could also open a quotation (' or ‘). */
const SURE_APOS = /^'(tis|twas|twere|twill|twould|twixt|tween|til|till|em|cause|bout|neath|gainst|mongst|n|un|uns|tisn't|twasn't|twon't|cos|coz)(?![\p{L}])/iu;
/** Final consonant or g dropped and marked with an apostrophe. */
const DROPPED = /^(an|o|th|ol|wi|t|d|yo|mos|jes|las|ha|fo|mo|po|lil|li|bes|firs|tha|ole|roun|gi|gie|a|fro|spen|don|han|soun|groun|aroun|behin|fin|min|wil|chil|fiel|tol|col|eas|wes|nex|mus|trus|coas|jus|exac|insis|kep|slep|lef|sof|swif|af)$/;

const D = "\\d{1,3}(?:,\\d{3})+|\\d+";
const NUM = `(?:${D})(?:\\.\\d+)?`;
const AP = "a\\.\\s?m\\.|p\\.\\s?m\\.|A\\.\\s?M\\.|P\\.\\s?M\\.|(?:am|pm|AM|PM)\\b";
/** All sticky: they must match exactly where the scan stands. */
const RE = {
  url: /(?:https?:\/\/|www\.)[^\s<>"“”)\]]+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|edu|gov|io|co\.uk|ch|de|fr)\b(?:\/[^\s<>"“”)\]]*)?/iy,
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/y,
  footnote: /\[(?:\d{1,3}(?:\s*[,–-]\s*\d{1,3})*|[*†‡§]|note \d+|citation needed)\]|[*†‡]+|[⁰¹²³⁴⁵⁶⁷⁸⁹]+/y,
  money: new RegExp(`(${CUR})\\s?(${NUM})(?:\\s?[–—-]\\s?(?:${CUR})?\\s?(${NUM}))?(?:\\s?(thousand|million|billion|trillion|hundred|bn|mn|tn|[kKmMbB])\\b)?`, "y"),
  oldMoney: /£\s?(\d+)[,.]?\s(\d{1,2})s\.?(?:[,\s]+(\d{1,2})d\b\.?)?/y,
  moneyAfter: new RegExp(`(${NUM})(?:\\s?(thousand|million|billion|trillion|bn|mn))?\\s?(CHF|EUR|USD|GBP|SFr|JPY|[€£¥¢₹])(?![A-Za-z\\d])`, "y"),
  isoDate: /(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/y,
  slashDate: /(\d{1,2})([/.])(\d{1,2})\2((?:1\d|20)\d{2}|\d{2})\b(?!\.\d)/y,
  dmy: new RegExp(`(\\d{1,2})(st|nd|rd|th)?(\\s(?:of\\s)?)(${MONTH_RE})(?:(,?\\s)(\\d{4})\\b)?`, "y"),
  mdy: new RegExp(`(${MONTH_RE})\\s(\\d{1,2})(st|nd|rd|th)?\\b(?!\\s?[:%]|[,.]\\d)(?:\\s?[–-]\\s?(\\d{1,2})\\b)?(?:,?\\s(\\d{4})\\b)?`, "y"),
  monthYear: /((?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.)(?=,?\s\d{4}\b)/y,
  time: new RegExp(`(\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?!\\d)(?:\\s?(${AP}))?`, "y"),
  timeAp: new RegExp(`(\\d{1,2})(?:\\.(\\d{2}))?\\s?(${AP})`, "y"),
  ratio: /(\d{1,3}):(\d{1,3})(?!\d)/y,
  phone: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]\d{2,4}){2,5}\b|\(\d{3}\)\s?\d{3}[-.\s]\d{4}|\d{3}-\d{4}\b/y,
  frac: /(?:(\d+)[\s-])?(\d{1,3})\s?[/⁄]\s?(\d{1,4})(?![\d/])(?:(?:st|nd|rd|th)s?)?/y,
  fracChar: new RegExp(`(\\d+)?[\\s-]?(${FR})`, "y"),
  decade: /['’]?(\d{2}|\d{4})['’]?s\b/y,
  shortYear: /['’](\d{2})\b(?!['’]?s)/y,
  range: new RegExp(`(${NUM})(\\s?[–—‒-]\\s?)(${NUM})(?![\\d-]|\\.\\d|st|nd|rd|th)`, "y"),
  version: /\d+(?:\.\d+){2,}/y,
  ordinal: /(\d{1,3}(?:,\d{3})+|\d+)(?:st|nd|rd|th|ST|ND|RD|TH)\b/y,
  height: /(\d)['’′]\s?(\d{1,2})(?:["”″]|''|′′)/y,
  dim: new RegExp(`(${NUM})\\s?[x×]\\s?(?=\\d)`, "y"),
  num: new RegExp(`${NUM}|\\.\\d+`, "y"),
  alnum: /(?=[A-Za-z]*-?\d)(?=\d*[A-Za-z])[A-Za-z\d]+(?:-\d+)?/y,
  initials: /(?:\p{L}\.\s?){2,}(?!\p{L}{2}(?<!\p{Lu}\p{Ll}))|\p{Lu}\.(?=\s\p{Lu}|,|\s?\()/uy,
  word: /['’‘]?\p{L}[\p{L}\p{M}]*(?:['’]\p{L}+)*/uy,
  code: /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+|[^A-Za-z\d]/g,
};

/** Room 101 → one oh one; a 747 → seven forty-seven. */
function threes(d: string): string[] {
  return +d.slice(1) ? [...cardinal(d[0]), ...(d[1] === "0" ? ["oh"] : []), ...cardinal(d.slice(1))] : cardinal(d);
}

export interface NormalizeOptions {
  accent: Accent;
  heading?: boolean;
  /** Is this spelling (lower case) in the dictionary? */
  known: (w: string) => boolean;
}

/** Cleaned text → words and punctuation in reading order. */
export function normalize(text: string, opt: NormalizeOptions): Item[] {
  return new Scanner(text, opt).run();
}

class Scanner {
  private readonly items: Item[] = [];
  private i = 0;
  private readonly gb: boolean;
  private readonly accent: Accent;
  private readonly known: (w: string) => boolean;
  /** Mostly capitals: a heading or shouting, so capitals mean nothing. */
  private readonly allCaps: boolean;

  constructor(
    private readonly text: string,
    private readonly opt: NormalizeOptions,
  ) {
    this.accent = opt.accent;
    this.gb = opt.accent === "gb";
    this.known = opt.known;
    const alpha = text.match(/\p{L}{2,}/gu) ?? [];
    const caps = alpha.filter((w) => w === w.toUpperCase());
    this.allCaps = caps.length >= 2 && caps.length >= alpha.length * 0.7 && caps.some((w) => w.length > 3);
  }

  run(): Item[] {
    this.headingNumeral();
    while (this.i < this.text.length) {
      const c = this.text[this.i];
      if (c === " ") {
        this.i++;
        continue;
      }
      const fresh = this.i === 0 || !/[\p{L}\p{N}]/u.test(this.text[this.i - 1]);
      if (fresh && /[A-Za-z0-9]/.test(c) && this.web()) continue;
      if (this.footnote(c)) continue;
      if (fresh && /[$£€¥₹₽₩CSUEGJA]/.test(c) && this.money()) continue;
      if (/[\d½¼¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞⅐⅑⅒]/.test(c) || (/[.'’−–+(-]/.test(c) && /^[.'’−–+(-]\(?\d/.test(this.text.slice(this.i, this.i + 3)))) {
        if (this.numeric(c, fresh)) continue;
      }
      if (fresh && /[JFMASOND]/.test(c) && this.monthDay()) continue;
      const apostrophe = /['’‘]/.test(c) && fresh && (c === "’" ? LEADING_APOS : SURE_APOS).test("'" + this.text.slice(this.i + 1, this.i + 14));
      if ((apostrophe || /\p{L}/u.test(c)) && this.word(fresh)) continue;
      if (this.punctuation(c)) continue;
      this.symbol(c, fresh);
    }
    return this.items;
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private m(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.i;
    return re.exec(this.text);
  }

  /** Add read-out words for the page range [start, end). */
  private say(list: readonly string[], start: number, end: number, extra: Partial<Word> = {}): void {
    for (const w of list.flatMap((x) => x.split(" "))) {
      if (w) this.items.push({ text: w, start, end, glued: false, expanded: true, ...(/^[A-Z]{1,4}$/.test(w) ? { letters: true } : {}), ...extra });
    }
  }

  private letters(s: string, start: number, end: number): void {
    this.items.push({ text: s, start, end, glued: false, letters: true });
  }

  private mark(punct: string, len: number): true {
    this.items.push({ punct, start: this.i, end: this.i + len, glued: this.i === 0 || this.text[this.i - 1] !== " " });
    this.i += len;
    return true;
  }

  /** The word before, unless punctuation separates it. */
  private prev(back = 1): Word | null {
    for (let k = this.items.length - 1; k >= 0; k--) {
      const it = this.items[k];
      if (isMark(it)) return null;
      if (--back === 0) return it;
    }
    return null;
  }

  /** Does the text after `at` start a new sentence (or end)? */
  private endsSentence(at: number): boolean {
    return /^["”’')\]]*(?:\s*$|\s+["“‘(]?\p{Lu})/u.test(this.text.slice(at, at + 12) || " ");
  }

  /** Letters and digits that aren't prose: URL parts, codes, formulas. */
  private code(s: string, start: number, end: number): void {
    for (const p of s.match(RE.code) ?? []) {
      if (/^\d+$/.test(p)) this.say(p.length > 4 || p[0] === "0" ? digits(p) : p.length === 4 ? year(p) : cardinal(p, this.accent), start, end);
      else if (/^[A-Za-z]/.test(p)) {
        const w = p.toLowerCase();
        if (w.length > 1 && this.known(w) && !(p.length < 4 && p === p.toUpperCase())) this.say([w], start, end);
        else if (w.length <= 3 || !/[aeiouy]/.test(w)) this.letters(w.toUpperCase(), start, end);
        else this.say([w], start, end);
      } else this.say([{ ".": "dot", "/": "slash", "-": "dash", _: "underscore", "@": "at" }[p] ?? ""], start, end);
    }
  }

  private monthName(s: string): string {
    const k = s.replace(/\.$/, "").toLowerCase();
    return MONTH_ABBR[k] ?? MONTHS.find((x) => x.toLowerCase() === k) ?? s;
  }

  /** The unit after a number that ends at `at`. */
  private unitAfter(at: number, value: string): { len: number; words: string[] } | null {
    UNIT_AFTER.lastIndex = at;
    const u = UNIT_AFTER.exec(this.text);
    if (!u) return null;
    const key = u[2];
    if ((key === "s" || key === "K") && !u[1]) return null; // "80s", "4K"
    if (RISKY_UNITS.has(key) && u[1]) {
      // "5 m high", "10 g of", but never "2 in the morning" or "5 A day".
      const after = this.text.slice(at + u[0].length, at + u[0].length + 12);
      const strict = /^(in|bar|ha|s|h|A|K|V|W|J|N)$/.test(key);
      if (key === "in" && !u[3]) return null;
      if (strict ? !u[3] && !/^\s?([),;]|$)/.test(after) : !/^(\s(of|high|long|wide|deep|tall|thick|away|per|and|above|below|from|to|in)\b|\s?[),;.×]|$)/.test(after)) return null;
    }
    const spelled = UNITS[key][value === "1" ? 0 : 1];
    return { len: u[0].length, words: (this.gb ? spelled.replace(/meter/g, "metre").replace(/liter/g, "litre") : spelled).split(" ") };
  }

  private addUnit(value: string): void {
    const u = this.unitAfter(this.i, value);
    if (!u) return;
    this.say(u.words, this.i, this.i + u.len);
    this.i += u.len;
  }

  // ── Headings ─────────────────────────────────────────────────────────────

  /** A heading that is only a numeral, or starts with one: "IV", "XII. The Storm", "I. Introduction". */
  private headingNumeral(): void {
    const lead = /^\s*([IVXLC]+)(\.(?=\s|$)|\s*$|(?=\s*[—–:-]\s))/.exec(this.text);
    if (!lead || !romanValue(lead[1])) return;
    const numeral = lead[1];
    const at = this.text.indexOf(numeral);
    const rest = this.text.slice(at + numeral.length).replace(/^[.\s—–:-]+/, "");
    if (numeral.length === 1) {
      if (!"IVX".includes(numeral)) return; // "C." and "L." are initials or marks
      if (lead[2] !== "." && !this.opt.heading) return;
      if (/^[A-Z]\./.test(rest)) return; // "I. M. Pei"
    }
    if (lead[2] === "." && rest && (!/^["“'‘(]?\p{Lu}/u.test(rest) || rest.length > 90) && !this.opt.heading) return;
    this.say(cardinal(String(romanValue(numeral)), this.accent), at, at + numeral.length);
    this.i = at + numeral.length;
  }

  // ── Web addresses, footnote marks ────────────────────────────────────────

  private web(): boolean {
    let r = this.m(RE.email);
    const start = this.i;
    if (r) {
      const at = start + r[0].indexOf("@");
      this.code(r[0].slice(0, at - start), start, at);
      this.say(["at"], at, at + 1);
      this.code(r[0].slice(at - start + 1), at + 1, start + r[0].length);
      this.i += r[0].length;
      return true;
    }
    r = this.m(RE.url);
    if (!r || /^[\d.]+$/.test(r[0])) return false;
    const raw = r[0].replace(/[.,;:!?]+$/, "");
    this.code(raw.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[?#].*$/, "").replace(/\/$/, ""), start, start + raw.length);
    this.i += raw.length;
    return true;
  }

  private footnote(c: string): boolean {
    const { text, i } = this;
    const r = this.m(RE.footnote);
    if (r) {
      // "x²", "10³" are powers; "said²" is a note.
      if (/^[²³]$/.test(r[0]) && /(?:^|[^\p{L}])(?:\p{L}|mc|[ckm]m|\p{L}?\d+)$|\)$/u.test(text.slice(0, i))) {
        this.say([r[0] === "²" ? "squared" : "cubed"], i, i + 1);
        this.i++;
        return true;
      }
      return this.mark("", r[0].length);
    }
    // A note number stuck to the end of a clause in a PDF: "the war.12 After".
    if (/\d/.test(c) && i > 2 && /[\p{L})”"’][.,;:!?]?[.,;:!?”"’]$/u.test(text.slice(i - 3, i)) && /[.,;:!?”"]/.test(text[i - 1])) {
      const f = /^\d{1,3}(?=\s|$)/.exec(text.slice(i, i + 5));
      if (f) return this.mark("", f[0].length);
    }
    return false;
  }

  // ── Money ────────────────────────────────────────────────────────────────

  private amount(v: string, cur: { one: string; many: string; sub?: Unit }): string[] {
    const [whole, cents] = v.replace(/,/g, "").split(".");
    if (cents?.length === 2 && cur.sub) {
      const main = +whole || !+cents ? [...cardinal(whole, this.accent), +whole === 1 ? cur.one : cur.many] : [];
      return +cents ? [...main, ...(main.length ? ["and"] : []), ...cardinal(cents), cur.sub[+cents === 1 ? 0 : 1]] : main;
    }
    return [...number(v, this.accent), v === "1" ? cur.one : cur.many];
  }

  private money(): boolean {
    const { text, i } = this;
    let r = this.m(RE.oldMoney);
    if (r) {
      this.say([...cardinal(r[1], this.accent), r[1] === "1" ? "pound" : "pounds", ...cardinal(r[2]), r[2] === "1" ? "shilling" : "shillings", ...(r[3] ? ["and", ...({ 1: ["a", "penny"], 3: ["threepence"], 4: ["fourpence"], 6: ["sixpence"] }[+r[3]] ?? [...cardinal(r[3]), "pence"])] : [])], i, i + r[0].length);
      this.i += r[0].length;
      return true;
    }
    r = this.m(RE.money);
    if (!r) return false;
    const cur = CURRENCY[r[1].replace(/\.$/, "")];
    const [, , a, b, scale] = r;
    const end = i + r[0].length;
    const adjective = /^-\p{L}/u.test(text.slice(end, end + 2)); // "a $100-a-day habit"
    const out = b ? [...number(a, this.accent), "to"] : [];
    const v = b ?? a;
    if (scale) out.push(...number(v, this.accent), SCALE[scale], adjective ? cur.one : cur.many);
    else if (adjective) out.push(...number(v, this.accent), cur.one);
    else out.push(...this.amount(v, cur));
    this.say(out, i, end);
    this.i = end;
    return true;
  }

  // ── Numbers ──────────────────────────────────────────────────────────────

  private clock(h: string, mi: string | undefined, ap: string | undefined, start: number, end: number): void {
    const w = cardinal(h, this.accent);
    if (mi === undefined || +mi === 0) {
      if (!ap) w.push(+h > 12 || +h === 0 ? "hundred" : "o'clock");
    } else w.push(...(mi[0] === "0" ? ["oh", ...cardinal(mi)] : cardinal(mi)));
    this.say(w, start, end);
    if (ap) this.letters(/^a/i.test(ap) ? "AM" : "PM", start, end);
  }

  /** A whole number in context: a year, a room number, or a quantity. */
  private plain(s: string, start: number, end: number): void {
    const prev = this.prev();
    const next = /^\s([\p{L}'’]+)/u.exec(this.text.slice(end, end + 30))?.[1] ?? "";
    if (/^\d{4}$/.test(s) && +s >= 1010 && +s < 2100) {
      const counted = (/^[a-z]+[^s\W]s$/.test(next) && !/^(was|is|has|as|its|this|his|years?|always|perhaps|saw|thus|does|marks?|brings?|sees|shows|towards)$/.test(next)) || /^(people|men|women|feet|children)$/.test(next);
      if (counted && +s % 100 !== 0 && !(prev && YEAR_BEFORE.test(prev.text) && !/^(from|by|around)$/i.test(prev.text))) return this.say(cardinal(s, this.accent), start, end);
      return this.say(year(s, this.accent), start, end);
    }
    if (/^\d{3}$/.test(s) && prev && PAIR_BEFORE.test(prev.text) && +s % 100) {
      return this.say(threes(s), start, end);
    }
    if (/^0\d+$/.test(s)) return this.say(digits(s, "oh"), start, end);
    this.say(cardinal(s, this.accent), start, end);
  }

  private numeric(c: string, fresh: boolean): boolean {
    const { text, i, accent } = this;
    const prev = this.prev();
    let r: RegExpExecArray | null;
    const emit = (list: readonly string[], len: number): true => {
      this.say(list, i, i + len);
      this.i = i + len;
      return true;
    };

    if (fresh) {
      if ((r = this.m(RE.isoDate))) return emit([MONTHS[+r[2] - 1], ...ordinal(r[3]), ...year(r[1], accent)], r[0].length);
      if ((r = this.m(RE.slashDate))) {
        // 12/25/2020 is American; 25/12/2020 and 25.12.2020 put the day first.
        const dayFirst = +r[1] > 12 || r[2] === "." || (this.gb && +r[3] <= 12);
        const day = dayFirst ? r[1] : r[3];
        const mon = +(dayFirst ? r[3] : r[1]);
        if (mon >= 1 && mon <= 12 && +day >= 1 && +day <= 31 && (r[4].length === 4 || r[2] === "/")) {
          const y = r[4].length === 2 ? (+r[4] > 40 ? "19" : "20") + r[4] : r[4];
          return emit(this.gb ? ["the", ...ordinal(day), "of", MONTHS[mon - 1], ...year(y, accent)] : [MONTHS[mon - 1], ...ordinal(day), ...year(y, accent)], r[0].length);
        }
      }
      if ((r = this.m(RE.phone))) {
        const count = r[0].replace(/\D/g, "").length;
        const grouped = /^\d{1,3}(?:[ .]\d{3})+$/.test(r[0]); // 10 000 000
        if (count >= 7 && !grouped && !/^\d{4}[-–]\d{4}$/.test(r[0])) return emit((r[0].match(/\+|\d+/g) ?? []).flatMap((g) => (g === "+" ? ["plus"] : digits(g, "oh"))), r[0].length);
        if (grouped && count >= 5) return emit(cardinal(r[0], accent), r[0].length);
      }
      if ((r = this.m(RE.dmy)) && +r[1] >= 1 && +r[1] <= 31) return this.dayMonth(r, prev);
      if ((r = this.m(RE.time)) && +r[2] < 60 && +r[1] <= 24 && !/^(ratio|odds|scale|score)$/i.test(prev?.text ?? "")) {
        const len = r[0].length - (r[4]?.endsWith(".") && this.endsSentence(i + r[0].length) ? 1 : 0);
        if (r[3]) return emit([r[1], r[2], r[3]].flatMap((x, k) => (k && x[0] === "0" ? digits(x, "oh") : cardinal(x))), len);
        this.clock(r[1], r[2], r[4], i, i + len);
        this.i = i + len;
        return true;
      }
      if ((r = this.m(RE.ratio))) return emit([...cardinal(r[1]), ...(prev && /^\p{Lu}/u.test(prev.text) ? [] : ["to"]), ...cardinal(r[2])], r[0].length);
      if ((r = this.m(RE.timeAp)) && +r[1] >= 1 && +r[1] <= 24) {
        const len = r[0].length - (r[3].endsWith(".") && this.endsSentence(i + r[0].length) ? 1 : 0);
        this.clock(r[1], r[2], r[3], i, i + len);
        this.i = i + len;
        return true;
      }
      if ((r = this.m(RE.decade)) && r[1].endsWith("0") && r[1] !== "00") return emit(pluralLast(r[1].length === 4 ? year(r[1], accent) : cardinal(r[1])), r[0].length);
      if (/['’]/.test(c)) {
        if ((r = this.m(RE.shortYear))) return emit(r[1][0] === "0" ? ["oh", ...cardinal(r[1])] : cardinal(r[1]), r[0].length);
        return false;
      }
      if ((r = this.m(RE.moneyAfter))) {
        if (r[3] === "¢") return emit([...number(r[1], accent), r[1] === "1" ? "cent" : "cents"], r[0].length);
        const cur = CURRENCY[r[3]];
        return emit(r[2] ? [...number(r[1], accent), SCALE[r[2]], cur.many] : this.amount(r[1], cur), r[0].length);
      }
      if ((r = this.m(RE.fracChar))) {
        const f = fraction(...FRACTION_CHARS[r[2]], accent)!;
        if (r[2] === "½" && !r[1] && /^\s(?:an?|the|of|my|his|her|its|their)\b/.test(text.slice(i + 1))) return emit(["half"], r[0].length);
        const whole = r[1] ? [...cardinal(r[1], accent), "and"] : [];
        emit([...whole, ...(f[0] === "one" && (r[1] || this.gb) ? ["a", ...f.slice(1)] : f)], r[0].length);
        this.addUnit(r[1] ? "2" : "1");
        return true;
      }
      if ((r = this.m(RE.frac))) {
        if (r[0] === "9/11") return emit(["nine", "eleven"], r[0].length);
        if (r[0] === "24/7") return emit(["twenty", "four", "seven"], r[0].length);
        const f = fraction(r[2], r[3], accent);
        const whole = r[1] ? cardinal(r[1], accent) : [];
        if (f) return emit(whole.length ? [...whole, "and", ...(f[0] === "one" ? ["a", ...f.slice(1)] : f)] : f, r[0].length);
        return emit([...whole, ...cardinal(r[2], accent), "over", ...cardinal(r[3], accent)], r[0].length);
      }
      if ((r = this.m(RE.version))) return emit(r[0].split(".").flatMap((p, k) => (k ? ["point", ...cardinal(p)] : cardinal(p))), r[0].length);
      if ((r = this.m(RE.dim))) return emit([...number(r[1], accent), /\s×\s/.test(r[0]) ? "times" : "by"], r[0].trimEnd().length);
      if ((r = this.m(RE.height))) return emit([...cardinal(r[1]), "foot", ...cardinal(r[2])], r[0].length);
      if ((r = this.m(RE.range)) && (r[2].trim() === r[2] || /[–‒]/.test(r[2]))) return this.range(r);
      if ((r = this.m(RE.ordinal))) return emit(ordinal(r[1], accent), r[0].length);
    }

    if (/[-−–+]/.test(c) && fresh && (i === 0 || /[\s(=×]/.test(text[i - 1])) && /^.(?:\d|\.\d)/.test(text.slice(i, i + 3))) {
      if (c === "–" && prev) return false;
      return emit([c === "+" ? "plus" : "minus"], 1);
    }
    if (!/\d/.test(c)) {
      if (c === "." && fresh && (r = this.m(RE.num))) return emit(decimal(r[0], accent), r[0].length);
      return false;
    }
    r = this.m(RE.num)!;
    const value = r[0];
    const end = i + value.length;
    const unit = this.unitAfter(end, value);
    if (unit) {
      this.say(number(value, accent), i, end);
      this.say(unit.words, end, end + unit.len);
      this.i = end + unit.len;
      return true;
    }
    const stuck = /^[A-Za-z]+/.exec(text.slice(end, end + 12))?.[0] ?? "";
    // 10K, 300k are thousands; 4K and 221B are just letters.
    if (/^(k|m|bn|mn|tn)$/.test(stuck) || (stuck === "K" && value.length > 1)) return emit([...number(value, accent), SCALE[stuck]], value.length + stuck.length);
    if (stuck === "s") return emit(pluralLast(/^\d{3}$/.test(value) ? threes(value) : number(value, accent)), value.length + 1);
    if (stuck && (r = this.m(RE.alnum))) {
      this.code(r[0].replace(/-/g, ""), i, i + r[0].length); // 3D, 4x4
      this.i += r[0].length;
      return true;
    }
    if (/^\d+$/.test(value)) this.plain(value, i, end);
    else this.say(number(value, accent), i, end);
    this.i = end;
    if (/^['’]s\b/.test(text.slice(end, end + 3))) {
      const last = this.items[this.items.length - 1] as Word;
      last.text += "'s";
      this.i += 2;
    }
    return true;
  }

  /** "4 July 1776" → the fourth of July, seventeen seventy-six. */
  private dayMonth(r: RegExpExecArray, prev: Word | null): true {
    const start = this.i;
    const dayEnd = start + r[1].length + (r[2]?.length ?? 0);
    const bare = !r[2] && !/of/.test(r[3]) && prev?.text.toLowerCase() !== "the";
    this.say([...(bare ? ["the"] : []), ...ordinal(r[1])], start, dayEnd);
    const month = dayEnd + r[3].length;
    if (/of/.test(r[3])) this.items.push({ text: "of", start: dayEnd + 1, end: dayEnd + 3, glued: false });
    else this.say(["of"], month, month + r[4].length);
    this.items.push({ text: this.monthName(r[4]), start: month, end: month + r[4].length, glued: false, tag: "NNP" });
    this.i = month + r[4].length;
    if (r[6]) {
      const at = this.i + r[5].length;
      this.say(year(r[6], this.accent), at, at + 4);
      this.i = at + 4;
    }
    return true;
  }

  /** "1914–18", "pp. 12–15", "5-10 km". */
  private range(r: RegExpExecArray): true {
    const [, a, sep, b] = r;
    const start = this.i;
    const isYear = /^(1\d|20)\d\d$/.test(a) && (b.length === 2 || /^(1\d|20)\d\d$/.test(b));
    const aEnd = start + a.length;
    const bStart = aEnd + sep.length;
    const end = bStart + b.length;
    this.say(isYear ? year(a, this.accent) : number(a, this.accent), start, aEnd);
    this.say(["to"], aEnd, bStart);
    this.say(!isYear ? number(b, this.accent) : b.length === 4 ? year(b, this.accent) : b[0] === "0" ? ["oh", ...cardinal(b)] : cardinal(b), bStart, end);
    this.i = end;
    if (!isYear) this.addUnit(b);
    return true;
  }

  /** "May 3, 1921", "Sept. 5", "Jan. 1933". */
  private monthDay(): boolean {
    const { text, i } = this;
    let r = this.m(RE.mdy);
    if (r && +r[2] >= 1 && +r[2] <= 31) {
      const mEnd = i + r[1].length;
      this.items.push({ text: this.monthName(r[1]), start: i, end: mEnd, glued: false, tag: "NNP" });
      let e = mEnd + 1 + r[2].length + (r[3]?.length ?? 0);
      this.say([...(this.gb ? ["the"] : []), ...ordinal(r[2])], mEnd + 1, e);
      if (r[4]) {
        const at = text.indexOf(r[4], e);
        this.say(["to", ...(this.gb ? ["the"] : []), ...ordinal(r[4])], e, at + r[4].length);
        e = at + r[4].length;
      }
      this.i = e;
      if (r[5]) {
        const at = text.indexOf(r[5], e);
        if (text[e] === ",") this.mark(",", 1);
        this.say(year(r[5], this.accent), at, at + 4);
        this.i = at + 4;
      }
      return true;
    }
    r = this.m(RE.monthYear);
    if (!r) return false;
    this.items.push({ text: this.monthName(r[1]), start: i, end: i + r[1].length, glued: false, tag: "NNP" });
    this.i += r[1].length;
    return true;
  }

  // ── Words ────────────────────────────────────────────────────────────────

  private word(fresh: boolean): boolean {
    if (fresh && (this.abbreviation() || this.initials() || this.alphanumeric() || this.stutter())) return true;
    const { text, i: start } = this;
    if (/^['’‘]n['’‘]?(?=\s)/.test(text.slice(start, start + 4))) {
      const len = /['’‘]/.test(text[start + 2]) ? 3 : 2; // rock 'n' roll
      this.items.push({ text: "'n'", start, end: start + len, glued: false });
      this.i += len;
      return true;
    }
    const r = this.m(RE.word);
    if (!r) return false;
    let w = r[0].replace(/[’‘]/g, "'");
    let len = r[0].length;
    // A trailing apostrophe: "goin'", "the boys' books", but not a closing quote.
    if (/['’]/.test(text[start + len] ?? "") && !/\p{L}/u.test(text[start + len + 1] ?? "")) {
      const lw = w.toLowerCase();
      // An apostrophe glyph (’) never opens a quotation.
      const quoted = /(?:^|[\s(—–“"])['‘]\p{Lu}|(?:^|[\s(—–“"])‘\S|[,:]\s'\S/u.test(text.slice(0, start + 1).replace(/'(?:tis|twas|em|til|cause|n)\b/gi, ""));
      if ((/in$/.test(lw) && lw.length > 3 && this.known(lw + "g") && !(quoted && this.known(lw))) || (DROPPED.test(lw) && !quoted) || (/s$/.test(lw) && !quoted)) {
        w += "'";
        len++;
      }
    }
    const end = start + len;
    this.i = end;
    if (fresh && this.roman(w, start, end)) return true;
    const lw = w.toLowerCase();
    const prev = this.prev();
    if (w === "mc" && text[end] === "²") {
      this.letters("MC", start, end);
      return true;
    }
    if (fresh && NO_DOT_OK.has(lw) && (w !== w.toUpperCase() || this.allCaps) && !(/^(ms|lt)$/.test(lw) && !/^\s\p{Lu}/u.test(text.slice(end, end + 2)))) {
      this.say([ABBR[lw]], start, end, { expanded: false, ...(TITLES.has(lw) ? { tag: "NNP" } : {}) });
      return true;
    }
    if (fresh && lw === "w" && text[end] === "/") {
      const without = /^\/o(?!\p{L})/u.test(text.slice(end, end + 3));
      if (without || /^\/\s/.test(text.slice(end, end + 2))) {
        this.i = end + (without ? 2 : 1);
        this.say([without ? "without" : "with"], start, this.i);
        return true;
      }
    }
    const joined = !!prev && !prev.stutterOf && ((text[start - 1] === "-" && prev.end === start - 1) || prev.end === start);
    this.items.push({ text: w, start, end, glued: joined, ...(this.allCaps || (this.opt.heading && w.length > 1 && w === w.toUpperCase()) ? { styledCaps: true } : {}) });
    return true;
  }

  private abbreviation(): boolean {
    const { text, i: start } = this;
    const cit = /^(op|loc)\.\s?cit\./i.exec(text.slice(start, start + 10));
    if (cit) {
      const len = cit[0].length - (this.endsSentence(start + cit[0].length) ? 1 : 0);
      this.say([cit[1].toLowerCase(), "cit"], start, start + len);
      this.i += len;
      return true;
    }
    const r = /^((?:\p{L}\.)?\p{L}{1,7})\./u.exec(text.slice(start, start + 12));
    if (!r) return false;
    const raw = r[1];
    const key = raw.toLowerCase();
    const prev = this.prev();
    const end = start + r[0].length;
    const after = text.slice(end, end + 24);
    const capital = /^\p{Lu}/u.test(raw);
    const name = /^\s?(?:\p{Lu}|(?:de|de la|du|von|van)\s|[dlO][’'])/u.test(after);
    const take = (say: string, keepStop: boolean, extra: Partial<Word> = {}): true => {
      this.i = end - (keepStop ? 1 : 0);
      this.say([say], start, this.i, { expanded: false, ...extra });
      return true;
    };
    if (raw === key && BEFORE_YEAR[key] && /^\s?(?:\d{3,4}\b|\d{1,2} \p{Lu})/u.test(after)) return take(BEFORE_YEAR[key], false);
    if (BEFORE_NUMBER[key] && (raw.length > 1 || !capital)) {
      const num = /^\s?(?:\d|([ivxlc]+|[IVXLC]+)\b)/.exec(after);
      const v = num?.[1] ? romanValue(num[1].toUpperCase()) : 0;
      if (num && (v || !num[1]) && !(num[1] === "I" && key === "no")) {
        take(BEFORE_NUMBER[key], false);
        if (v) {
          // "p. xiv", "vol. III"
          const at = this.i + num[0].length - num[1].length;
          this.say(cardinal(String(v), this.accent), at, at + num[1].length);
          this.i = at + num[1].length;
        }
        return true;
      }
    }
    if (key === "st") {
      const address = !!prev && /^\p{Lu}/u.test(prev.text) && (!name || /\d+(?:st|nd|rd|th)?\s(?:\p{L}+\s)?$/u.test(text.slice(0, prev.start)));
      return take(address ? "street" : "saint", address && this.endsSentence(end), { tag: "NNP" });
    }
    if (key === "dr" && prev && /^\p{Lu}/u.test(prev.text) && /\d\s$/.test(text.slice(0, prev.start))) return take("drive", this.endsSentence(end));
    if (capital && DAY_ABBR[key] && /^,?\s(?:\d|\p{Lu}\p{Ll}+\.?\s\d)/u.test(after)) return take(DAY_ABBR[key], false);
    const next = /^\s\p{Lu}\p{Ll}/u.test(after);
    if (capital && next && !(prev && /^\p{Lu}/u.test(prev.text)) && /^(Fr|Br|Sr)$/.test(raw)) return take({ Fr: "father", Br: "brother", Sr: "sister" }[raw]!, false, { tag: "NNP" });
    if (key === "ed" && prev?.expanded && /(st|nd|rd|th)$/.test(text.slice(0, prev.end))) return take("edition", this.endsSentence(end));
    if (key === "eds") return take("editors", this.endsSentence(end));
    if (key === "rev" && /^\s?ed\b/.test(after)) return take("revised", false);
    if (capital && /^(Tues?|Thurs?|Thu|Wed|Fri|Mon)$/.test(raw) && /^\s?(?:[,;)]|$)/.test(after)) return take(DAY_ABBR[key], /^$/.test(after));
    if (raw === "M" && name && !/^\s?\p{Lu}\./u.test(after) && !(prev && (prev.letters || /^\p{Lu}/u.test(prev.text)) && prev.start > 0 && !/^(But|And|So|Yes|No|Then|When|If|For|Oh|Ah)$/.test(prev.text))) return take("monsieur", false, { tag: "NNP" });
    if (!ABBR[key] || (NEEDS_NAME.has(key) && !name)) return false;
    if (ONLY_MID.has(key)) {
      const firm = capital && !!prev && /^\p{Lu}/u.test(prev.text);
      if (key === "al" ? prev?.text !== "et" : !firm && !/^\s?(?:\p{Ll}|\d|[,;:)])/u.test(after)) return false;
      if (key !== "al" && !firm && key !== "ca" && !/^\s?[,;:)]|^\s\d/.test(after) && !["min", "max", "est"].includes(key)) return false;
    }
    if (TITLES.has(key)) return take(ABBR[key], false, { tag: "NNP" });
    return take(ABBR[key], !CONNECTORS.has(key) && this.endsSentence(end));
  }

  /** "J. R. R. Tolkien", "U.S.A.", "a.m.", "Ph.D." */
  private initials(): boolean {
    const { text, i: start } = this;
    const phd = /^Ph\.?\s?D\b\.?/.exec(text.slice(start, start + 8));
    if (phd) {
      const len = phd[0].length - (phd[0].endsWith(".") && this.endsSentence(start + phd[0].length) ? 1 : 0);
      this.letters("PHD", start, start + len);
      this.i += len;
      return true;
    }
    const r = this.m(RE.initials);
    if (!r) return false;
    const run = r[0].trimEnd();
    const ls = [...run.matchAll(/\p{L}/gu)];
    // "It was I. He left": the pronoun ending a sentence, not an initial.
    if (ls.length === 1 && run === "I." && this.prev()) return false;
    const spaced = /\.\s\p{L}/u.test(run);
    // "vitamin C. The": a letter that ends the sentence.
    if (ls.length === 1 && /^(vitamin|plan|type|grade|class|point|hepatitis|malcolm|option|exhibit|group|team|section|appendix|letter)$/i.test(this.prev()?.text ?? "")) {
      this.letters(ls[0][0], start, start + 1);
      this.i++;
      return true;
    }
    if (spaced || ls.length === 1) {
      for (const x of ls) this.letters(x[0].toUpperCase(), start + x.index, start + x.index + 2);
      this.i += run.length;
      return true;
    }
    const at = start + run.length;
    const keepStop = /^["”’')\]]*\s*$/.test(text.slice(at)) || (/^["”’')\]]*\s+["“‘(]?(?:The|A|An|He|She|It|They|We|I|In|But|And|This|That|There|His|Her|Then|When|If|On|At|For|You|My|What|No|As)\b/.test(text.slice(at, at + 12)) && !/^(e\.g|i\.e)/i.test(run));
    const len = run.length - (keepStop ? 1 : 0);
    this.letters(ls.map((x) => x[0].toUpperCase()).join(""), start, start + len);
    this.i += len;
    return true;
  }

  /** H2O, CO2, B2B, MP3, COVID-19, F-16, NaCl. */
  private alphanumeric(): boolean {
    const { text, i: start } = this;
    const salt = /^(?:NaCl|NaOH|HCl|KCl|MgO|FeO|CaO|pH|kWh|mRNA|tRNA|iOS)(?![\p{L}])/u.exec(text.slice(start, start + 6));
    if (salt) {
      this.letters(salt[0].toUpperCase().replace("KWH", "KWH"), start, start + salt[0].length);
      this.i += salt[0].length;
      return true;
    }
    // R&D, AT&T, M&Ms
    const pair = /^([A-Z]{1,3})&([A-Z]{1,3})(s?)(?!\p{L})/u.exec(text.slice(start, start + 9));
    if (pair) {
      const mid = start + pair[1].length;
      this.letters(pair[1], start, mid);
      this.say(["and"], mid, mid + 1);
      this.items.push(pair[3] ? { text: `${pair[2]}'s`, start: mid + 1, end: start + pair[0].length, glued: false } : { text: pair[2], start: mid + 1, end: start + pair[0].length, glued: false, letters: true });
      this.i += pair[0].length;
      return true;
    }
    const sub = /^(?:[A-Z][a-z]?[₀-₉\d]*)+/.exec(text.slice(start, start + 16));
    if (sub && /[₀-₉]/.test(sub[0])) {
      this.code(sub[0].replace(/[₀-₉]/g, (x) => String(SUB.indexOf(x))).replace(/[a-z]/g, (x) => x.toUpperCase()), start, start + sub[0].length);
      this.i += sub[0].length;
      return true;
    }
    const r = this.m(RE.alnum);
    if (!r) return false;
    const mm = /^([A-Za-z]+)-?(\d+)(s?)$/.exec(r[0]);
    if (mm) {
      const [, w, d, plural] = mm;
      const wEnd = start + w.length;
      const lw = w.toLowerCase();
      if ((w.length > 3 || (w.length > 1 && this.known(lw) && w !== w.toUpperCase())) && /[aeiouy]/i.test(w)) this.items.push({ text: w === w.toUpperCase() ? lw : w, start, end: wEnd, glued: false });
      else this.letters(w.toUpperCase(), start, wEnd);
      const at = start + r[0].length - d.length - plural.length;
      const n = d.length === 4 ? year(d) : d[0] === "0" ? digits(d, "oh") : d.length === 3 ? threes(d) : cardinal(d);
      this.say(plural ? pluralLast(n) : n, at, start + r[0].length);
    } else this.code(r[0].replace(/-/g, ""), start, start + r[0].length);
    this.i = start + r[0].length;
    return true;
  }

  /** "w-what", "b-b-but". */
  private stutter(): boolean {
    const st = /^(\p{L}{1,2})-(?:\1-)*(?=(\p{L}{2,}))/iu.exec(this.text.slice(this.i, this.i + 30));
    if (!st) return false;
    const bit = st[1].toLowerCase();
    if (!st[2].toLowerCase().startsWith(bit) || st[2].length <= bit.length || /^(co|re|de|a|x|t|e|u)$/.test(bit) || (st[1] !== bit && /^\p{Ll}/u.test(st[2]) && st[2].length > 6)) return false;
    const reps = st[0].split("-").length - 1;
    for (let k = 0; k < reps; k++) {
      const at = this.i + k * (bit.length + 1);
      this.items.push({ text: bit, start: at, end: at + bit.length, glued: false, stutterOf: st[2].toLowerCase() });
    }
    this.i += st[0].length;
    return true;
  }

  /** Roman numerals in context: chapters, monarchs, world wars. */
  private roman(w: string, start: number, end: number): boolean {
    const { text } = this;
    const prev = this.prev();
    const before = prev?.text.toLowerCase() ?? "";
    const up = w.replace(/'s$/, "");
    if (/^[ivxl]+$/.test(up)) {
      const listed = text[start - 1] === "(" && text[end] === ")"; // "(iii)"
      if (!listed && (up === "i" || !prev || !NUMBERED.has(before))) return false;
      const v = romanValue(up.toUpperCase());
      if (v) this.say(cardinal(String(v)), start, end);
      return !!v;
    }
    const v = up === up.toUpperCase() ? romanValue(up) : 0;
    if (!v) return false;
    const next = /^\s([\p{L}']+)/u.exec(text.slice(end, end + 20))?.[1] ?? "";
    if (prev && !prev.expanded && NUMBERED.has(before) && (up !== "I" || !/^\s\p{Ll}/u.test(text.slice(end)))) {
      this.say(cardinal(String(v), this.accent), start, end);
      return true;
    }
    if (prev?.expanded && /^(and|to)$/.test(before) && up.length > 1) {
      this.say(cardinal(String(v), this.accent), start, end);
      return true;
    }
    const named = !!prev && /^\p{Lu}\p{L}/u.test(prev.text);
    const regnal = named && REGNAL.has(before) && v < 40 && !/^[CDML]$/.test(up) && !(before === "malcolm" && up === "X") && !(up === "I" && (PRONOUN_VERB.test(next) || (COMMON_NAMES.has(before) && !/^\s(of|the|and|in|\()/.test(text.slice(end)))));
    const two = this.prev(2);
    // "John Smith III" is a person; "Apollo XIII" a thing.
    const person = named && !regnal && up.length > 1 && v < 11 && up !== "MI" && !!two && two.start > 0 && /^\p{Lu}/u.test(two.text) && !/^(the|a)$/i.test(two.text);
    if (regnal || person) {
      const o = ["the", ...ordinal(String(v), this.accent)];
      if (up !== w) o[o.length - 1] += "'s";
      this.say(o, start, end);
      return true;
    }
    if (up.length > 1 && !(this.allCaps && this.known(up.toLowerCase())) && /^(II|III|IV|VII|VIII|IX|XI{1,3}|XIV|XVI{0,3}|XIX|XX[IVX]+)$/.test(up)) {
      this.say(cardinal(String(v), this.accent), start, end);
      return true;
    }
    return false;
  }

  // ── Punctuation and symbols ──────────────────────────────────────────────

  private punctuation(c: string): boolean {
    const { text, i } = this;
    const next = text[i + 1] ?? " ";
    const before = i > 0 ? text[i - 1] : " ";
    const rest = text.slice(i, i + 12);
    switch (c) {
      case ".":
      case "…": {
        const r = /^(?:\.\s?){2,}\.?|^…\.?/.exec(rest);
        return r ? this.mark("…", r[0].trimEnd().length) : this.mark(".", 1);
      }
      case "?":
      case "!": {
        const r = /^[?!]+/.exec(rest)!;
        return this.mark(r[0].includes("?") ? "?" : "!", r[0].length);
      }
      case ",":
      case ";":
      case ":":
        return this.mark(c, 1);
      case "—":
      case "–":
        return this.mark("—", /^[—–-]+/.exec(rest)![0].length);
      case "-": {
        const r = /^-{2,}/.exec(rest);
        if (r) return this.mark("—", r[0].length);
        if (before === " " && next === " ") return this.mark("—", 1);
        this.i++; // a hyphen inside a compound: the next word is glued on
        return true;
      }
      case '"':
        return this.mark(/[\s(—–-]/.test(before) && next !== " " ? "“" : "”", 1);
      case "“":
      case "«":
      case "„":
        return this.mark("“", 1);
      case "”":
      case "»":
        return this.mark("”", 1);
      case "'":
      case "‘":
      case "’": {
        // Single quotes as quotation marks (British books) work like double ones.
        if (c !== "’" && /[\s(—–“"-]/.test(before) && next !== " ") return this.mark("“", 1);
        const opened = this.items.some((x) => isMark(x) && x.punct === "“" && /['‘]/.test(text[x.start]));
        return this.mark((opened && /[\p{L}\p{N};:—]/u.test(before)) || /[.,!?…]/.test(before) ? "”" : "", 1);
      }
      case "(":
      case ")":
        return this.mark(c, 1);
      case "[":
      case "]":
      case "{":
      case "}":
      case "_":
      case "|":
      case "\\":
        return this.mark("", 1);
    }
    return false;
  }

  private symbol(c: string, fresh: boolean): void {
    const { text, i } = this;
    const rest = text.slice(i, i + 12);
    if (SYMBOLS[c]) {
      this.say([SYMBOLS[c]], i, i + 1);
      this.i++;
      return;
    }
    let r: RegExpExecArray | null;
    if (c === "#" && /\d/.test(text[i + 1] ?? "")) {
      this.say(["number"], i, i + 1);
      this.i++;
    } else if (c === "~" && /^~\s?\d/.test(rest)) {
      this.say(["about"], i, i + 1);
      this.i++;
    } else if ((c === "<" || c === ">") && /^.\s?\d/.test(rest)) {
      this.say([c === "<" ? "less than" : "greater than"], i, i + 1);
      this.i++;
    } else if (c === "^" && (r = /^\^\(?([-−]?)(\d+)\)?/.exec(rest))) {
      this.say(!r[1] && r[2] === "2" ? ["squared"] : !r[1] && r[2] === "3" ? ["cubed"] : ["to the", ...(r[1] ? ["minus"] : []), ...ordinal(r[2])], i, i + r[0].length);
      this.i += r[0].length;
    } else if ((r = /^[\p{L}\p{M}\p{N}]+/u.exec(text.slice(i)))) {
      // Another script: kept as one word; silent if nothing can read it.
      this.items.push({ text: r[0], start: i, end: i + r[0].length, glued: !fresh });
      this.i += r[0].length;
    } else this.mark("", 1);
  }
}
