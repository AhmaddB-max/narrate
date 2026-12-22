/**
 * How alike do two pronunciations sound? Phonemes are Misaki's (Kokoro's own
 * alphabet); espeak-ng IPA is converted. See README.md for the rules.
 */

export type Grade = "ok" | "minor" | "stress" | "wrong" | "guessed" | "missing";

interface Phone {
  p: string;
  /** Vowels only: 0 none, 1 secondary, 2 primary. */
  s: number;
  /** Word number inside the string (spaces separate words). */
  w: number;
  /** A word the system would hand to a neural guesser we can't run. */
  guess?: string;
}

const VOWELS = new Set([..."AIOQWYaiuæɑɒɔəɛɜɪʊʌoe"]);
const isV = (p: string) => VOWELS.has(p);

/** One spelling for sounds that are written differently but are the same sound. */
export function canon(ps: string): string {
  return ps
    .normalize("NFC")
    .replace(/[\u0361\u200d\u0329\u032f\u0303^]/g, "")
    .replace(/eɪ/g, "A").replace(/aɪ/g, "I").replace(/aʊ/g, "W").replace(/ɔɪ(?!ŋ)/g, "Y").replace(/Y(?=ŋ)/g, "ɔɪ").replace(/oʊ|əʊ/g, "O")
    .replace(/tʃ/g, "ʧ").replace(/dʒ/g, "ʤ").replace(/hw/g, "w").replace(/ʍ/g, "w")
    .replace(/ɚ/g, "əɹ").replace(/ɝ/g, "ɜɹ").replace(/ɜː?(?!ɹ)/g, "ɜɹ")
    .replace(/oː?(?=ɹ)/g, "ɔ").replace(/ː/g, "")
    .replace(/[ɐᵊᵻ]/g, (c) => (c === "ᵻ" ? "ɪ" : "ə"))
    .replace(/ɫ/g, "l").replace(/[rɻ]/g, "ɹ").replace(/g/g, "ɡ").replace(/ʔ/g, "t").replace(/T/g, "ɾ").replace(/x/g, "k").replace(/ʲ/g, "j")
    // glides nobody writes twice: sit-u(w)ation, be(y)ond
    .replace(/(?<=[ʧʤʃʒnljdt])[əʊu]w(?=[ˈˌ]?[əɪAɛæiɑ])/g, "u")
    .replace(/(?<=[iɪ])ə(?=ɹ)/g, "") // zero, period: "ear" with or without a glide
    .replace(/A(?=əɹ)/g, "ɛ") // they're, prayer
    .replace(/(?<=[nl])(?:j|ˌ?ɪ)(?=[əɪ])/g, "i").replace(/(?<=[nl])ˌi(?=[əɪ])/g, "i") // California, genius, million
    .replace(/(?<=[ʒʤʧ])w(?=[ˈˌ]?[əɪ])/g, "u")
    .replace(/ɔ(?=j[əɪ])/g, "Y")
    .replace(/(?<=[iɪYI])j(?=[ˈˌ]?[əɪAɛæɑɔOuʊ])/g, "");
}

export function parse(raw: string): Phone[] {
  const out: Phone[] = [];
  let stress = 0;
  let w = 0;
  // ⟦word⟧ = "goes to the guesser"
  for (const chunk of raw.split(/(⟦[^⟧]*⟧)/)) {
    if (chunk.startsWith("⟦")) {
      out.push({ p: "?", s: 0, w, guess: chunk.slice(1, -1) });
      continue;
    }
    for (const c of canon(chunk)) {
      if (c === "ˈ") stress = 2;
      else if (c === "ˌ") stress = Math.max(stress, 1);
      else if (/\s/.test(c)) w++;
      else if (isV(c)) {
        out.push({ p: c, s: stress, w });
        stress = 0;
      } else if (/\p{L}/u.test(c)) out.push({ p: c, s: 0, w });
      else if (c === "—" || c === "-" || c === "…") w++;
    }
  }
  return out;
}

const REDUCED = new Set(["ə", "ɪ", "ʌ", "ʊ"]);
const pair = (a: string, b: string, x: string, y: string) => (a === x && b === y) || (a === y && b === x);
const VOICE = ["pb", "td", "kɡ", "fv", "θð", "sz", "ʃʒ", "ʧʤ"];

/** 0 = nobody hears it; < 0.8 = small; ≥ 0.8 = a different sound. `nx` = next phone on either side. */
function sub(a: Phone, b: Phone, na: Phone | undefined, nb: Phone | undefined, pa: Phone | undefined): number {
  const x = a.p, y = b.p;
  if (x === y) return 0;
  const vx = isV(x), vy = isV(y);
  if (vx !== vy) return 2;
  if (vx) {
    const beforeR = na?.p === "ɹ" && nb?.p === "ɹ";
    if (pair(x, y, "ɔ", "ɑ")) return beforeR ? 0.5 : 0; // cot–caught
    if (pair(x, y, "ʌ", "ə")) return 0;
    if (pair(x, y, "a", "æ")) return 0;
    if (pair(x, y, "a", "ɑ") || pair(x, y, "ɒ", "ɑ")) return 0;
    if (beforeR) {
      const front = "ɛæAe", high = "ɪi", back = "ʊu", mid = "ɜəʌ";
      for (const set of [front, high, back, mid]) if (set.includes(x) && set.includes(y)) return 0;
      if ((back.includes(x) && y === "ɔ") || (back.includes(y) && x === "ɔ")) return 0.3; // poor, tour
      if ((back.includes(x) && mid.includes(y)) || (back.includes(y) && mid.includes(x))) return 0.3; // sure
      if ((x === "ɔ" && y === "O") || (x === "O" && y === "ɔ")) return 0;
    }
    if (a.s === 0 && b.s === 0) {
      if (REDUCED.has(x) && REDUCED.has(y)) return 0;
      if (pair(x, y, "i", "ɪ")) return 0;
      if (pair(x, y, "i", "ə")) return 0.25;
      if (pair(x, y, "u", "ʊ") || pair(x, y, "u", "ə")) return 0.2;
      const full = REDUCED.has(x) ? y : REDUCED.has(y) ? x : "";
      if (full && "ɛæɑɔɜa".includes(full)) return 0.3;
      if (full === "O" || full === "i") return 0.4;
    } else if (a.s < 2 && b.s < 2) {
      // One side marks a secondary stress: full vowel vs reduced one.
      const full = REDUCED.has(x) ? y : REDUCED.has(y) ? x : "";
      if (full && "ɛæɑɔɜaO".includes(full)) return 0.4;
      if (pair(x, y, "i", "ɪ") || pair(x, y, "i", "ə") || pair(x, y, "u", "ə") || pair(x, y, "u", "ʊ")) return 0.2;
      if (REDUCED.has(x) && REDUCED.has(y)) return 0.1;
    }
    return 1;
  }
  if (x === "ɾ" || y === "ɾ") return "td".includes(x === "ɾ" ? y : x) ? 0 : 1;
  if (pair(x, y, "n", "ŋ")) return "kɡ".includes(na?.p ?? "") || "kɡ".includes(nb?.p ?? "") ? 0 : 0.8;
  if (pair(x, y, "ʃ", "ʧ") && pa?.p === "n") return 0; // attention
  if (pair(x, y, "ʒ", "ʤ")) return 0.3; // garage, regime
  if (pair(x, y, "θ", "ð") || pair(x, y, "ʃ", "ʒ")) return 0.5;
  if (pair(x, y, "t", "d") && (na?.p === "θ" || nb?.p === "θ")) return 0.1; // width
  if (pair(x, y, "d", "ʤ") || pair(x, y, "t", "ʧ")) return na?.p === "u" || nb?.p === "u" || na?.p === "j" || nb?.p === "j" ? 0.3 : 1.2; // d(y)uty
  // s/z and t/d follow their neighbour by themselves: hu(s/z)band, tran(s/z)ition, plastic(z), face(d)
  if (pair(x, y, "s", "z") && na && (("bdɡvlmnɹwj".includes(na.p) && na.w === a.w) || (pa?.p === "n" && na.w === a.w))) return 0.3;
  if ((pair(x, y, "s", "z") || pair(x, y, "t", "d")) && pa && "ptkfθsʃʧ".includes(pa.p) && (!na || na.w !== a.w)) return 0.3;
  if (VOICE.some((v) => pair(x, y, v[0], v[1]))) return 0.9;
  return 1.2;
}

/** Cost of a sound on one side only. */
function gap(list: Phone[], i: number): number {
  const c = list[i], prev = list[i - 1], next = list[i + 1];
  if (c.guess) return 0.5;
  if (i === 0 && next && "ɹjw".includes(c.p) && isV(next.p)) return 0.2; // a linking sound from the word before: "for (r)an hour"
  if (isV(c.p)) {
    if (c.s === 0 && REDUCED.has(c.p)) {
      // fam(i)ly, ev(e)ry, hist(o)ry; syllabic l/n/m/r
      if (next && "ɹlnm".includes(next.p)) return 0.05;
      return 0.8;
    }
    return 1.2;
  }
  if (c.p === "j") return prev && "tdnslzθɹʃʧʤɾ".includes(prev.p) ? 0 : prev?.p === "ɡ" ? 0.4 : 0.8; // n(y)ew, fig(y)ure
  if (c.p === "t" || c.p === "d" || c.p === "ɾ") {
    if (prev && next && "nsflkp".includes(prev.p)) return isV(next.p) ? 0.4 : 0.15; // twen(t)y, mos(t)ly
    if (prev?.p === "n") return 0.4;
  }
  if (c.p === "ɹ" && prev?.p === "ɹ") return 0;
  if (c.p === "ɹ" && list.some((o, k) => k !== i && Math.abs(k - i) < 5 && o.p === "ɹ")) return 0.4; // gove(r)nor, lib(r)ary
  if (c.p === "ɡ" && prev?.p === "ŋ") return 0.3;
  if (c.p === "k" && prev?.p === "ŋ" && next && "θst".includes(next.p)) return 0.1; // streng(k)th
  if (c.p === "p" && prev?.p === "m") return 0.1;
  if (prev && prev.p === c.p) return 0; // rotten-ness
  return 1.2;
}

export interface Compared {
  grade: Grade;
  cost: number;
}

/** Grade `said` against one accepted pronunciation. */
export function compareOne(said: Phone[], want: Phone[]): Compared {
  if (!said.length) return { grade: "missing", cost: 9 };
  const n = want.length, m = said.length;
  const D: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
  const B: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  D[0][0] = 0;
  for (let i = 0; i <= n; i++)
    for (let j = 0; j <= m; j++) {
      if (i && D[i - 1][j] + gap(want, i - 1) < D[i][j]) { D[i][j] = D[i - 1][j] + gap(want, i - 1); B[i][j] = 1; }
      if (j && D[i][j - 1] + gap(said, j - 1) < D[i][j]) { D[i][j] = D[i][j - 1] + gap(said, j - 1); B[i][j] = 2; }
      if (i && j) {
        const c = D[i - 1][j - 1] + sub(want[i - 1], said[j - 1], want[i], said[j], want[i - 2]);
        if (c <= D[i][j]) { D[i][j] = c; B[i][j] = 3; }
      }
    }
  // Trace back.
  const steps: { a?: Phone; b?: Phone; c: number }[] = [];
  let i = n, j = m;
  while (i || j) {
    if (B[i][j] === 3) { steps.push({ a: want[i - 1], b: said[j - 1], c: sub(want[i - 1], said[j - 1], want[i], said[j], want[i - 2]) }); i--; j--; }
    else if (B[i][j] === 1) { steps.push({ a: want[i - 1], c: gap(want, i - 1) }); i--; }
    else { steps.push({ b: said[j - 1], c: gap(said, j - 1) }); j--; }
  }
  steps.reverse();
  // Stress, word by word (words of the accepted answer): only words with two or more vowels.
  let stressOff = false;
  let vowelOnly = true;
  let sum = 0, max = 0, restSum = 0, restMax = 0;
  const words = new Map<number, { a?: Phone; b?: Phone; c: number }[]>();
  let cur = 0;
  for (const s of steps) {
    if (s.a) cur = s.a.w;
    (words.get(cur) ?? words.set(cur, []).get(cur)!).push(s);
  }
  for (const list of words.values()) {
    const vs = list.filter((s) => (s.a && isV(s.a.p)) || (s.b && isV(s.b.p)));
    const aMax = Math.max(0, ...vs.map((s) => s.a?.s ?? 0));
    const bMax = Math.max(0, ...vs.map((s) => s.b?.s ?? 0));
    let off = false;
    if (vs.filter((s) => s.a && isV(s.a.p)).length > 1 && aMax === 2 && bMax > 0) {
      off = !vs.some((s) => s.a?.s === 2 && s.b?.s === bMax);
    }
    if (off) stressOff = true;
    for (const s of list) {
      sum += s.c;
      max = Math.max(max, s.c);
      const moved = off && s.a && s.b && isV(s.a.p) && isV(s.b.p) && (s.a.s === 2) !== (s.b.s === bMax);
      if (!moved) { restSum += s.c; restMax = Math.max(restMax, s.c); }
      if (s.c >= 0.8 && !moved) vowelOnly = false;
    }
  }
  const cost = sum + (stressOff ? 1 : 0);
  // Longer answers (numbers, phrases) may collect several small differences.
  const room = 1 + 0.25 * Math.max(0, words.size - 1);
  if (stressOff) return { grade: vowelOnly && restMax < 0.8 && restSum < room ? "stress" : "wrong", cost };
  if (max >= 0.8 || sum >= room) return { grade: "wrong", cost };
  return { grade: sum > 0.25 ? "minor" : "ok", cost };
}

const RANK: Record<Grade, number> = { ok: 0, minor: 1, stress: 2, wrong: 3, guessed: 4, missing: 5 };

export interface Graded extends Compared {
  best?: string;
  /** Set when it is a real pronunciation of this spelling, but the wrong one here. */
  otherReading?: boolean;
}

export function grade(said: string | Phone[], accept: string[], minor: string[] = [], reject: string[] = []): Graded {
  const s = typeof said === "string" ? parse(said) : said;
  if (s.some((p) => p.guess)) return { grade: "guessed", cost: 0 };
  let best: Graded = { grade: "missing", cost: 99 };
  for (const a of accept) {
    const c = compareOne(s, parse(a));
    if (RANK[c.grade] < RANK[best.grade] || (c.grade === best.grade && c.cost < best.cost)) best = { ...c, best: a };
  }
  for (const a of minor) {
    const c = compareOne(s, parse(a));
    if ((c.grade === "ok" || c.grade === "minor") && c.cost < best.cost) return { grade: "minor", cost: c.cost, best: accept[0] };
  }
  for (const r of reject) {
    const c = compareOne(s, parse(r));
    if (c.grade !== "missing" && c.cost < best.cost - 1e-9) return { grade: "wrong", cost: best.cost, best: best.best ?? accept[0], otherReading: true };
  }
  return best;
}

// ── Finding the target inside the sentence ─────────────────────────────────

function looseSub(a: Phone, b: Phone): number {
  if (a.p === b.p) return 0;
  const va = isV(a.p), vb = isV(b.p);
  if (va && vb) return REDUCED.has(a.p) || REDUCED.has(b.p) ? 0.3 : 0.5;
  if (va !== vb) return 1.3;
  if ((a.p === "ɾ" && "td".includes(b.p)) || (b.p === "ɾ" && "td".includes(a.p))) return 0;
  return VOICE.some((v) => pair(a.p, b.p, v[0], v[1])) ? 0.35 : 0.8;
}
const looseGap = (p: Phone) => (isV(p.p) && p.s === 0 ? 0.4 : 0.7);

// Small integer per sound, and a table of looseSub: this runs millions of times.
const IDS = new Map<string, number>();
const idOf = (p: string) => IDS.get(p) ?? (IDS.set(p, IDS.size), IDS.size - 1);
const MAX = 128;
const TABLE = new Float32Array(MAX * MAX).fill(-1);
function looseCost(a: Phone, b: Phone, ia: number, ib: number): number {
  const k = ia * MAX + ib;
  return TABLE[k] >= 0 ? TABLE[k] : (TABLE[k] = looseSub(a, b));
}

/** last[j] = cost of matching all of `ref` with said[0..j). A guessed word soaks up a stretch of `ref`. */
function prefixCosts(ref: Phone[], said: Phone[]): Float64Array {
  const n = ref.length, m = said.length, W = n + 1;
  const D = new Float64Array(W * (m + 1));
  const rid = ref.map((r) => idOf(r.p)), rgap = ref.map(looseGap);
  const out = new Float64Array(m + 1);
  for (let i = 1; i <= n; i++) D[i] = D[i - 1] + rgap[i - 1];
  out[0] = D[n];
  for (let j = 1; j <= m; j++) {
    const s = said[j - 1], row = j * W, prev = row - W;
    if (s.guess) {
      const len = Math.max(2, s.guess.length * 0.85);
      for (let i = 0; i <= n; i++) {
        let c = i ? D[row + i - 1] + rgap[i - 1] : Infinity;
        for (let k = Math.min(i, 18); k >= 0; k--) c = Math.min(c, D[prev + i - k] + 0.12 * Math.abs(k - len) + 0.2);
        D[row + i] = c;
      }
    } else {
      const g = looseGap(s), sid = idOf(s.p);
      D[row] = D[prev] + g;
      for (let i = 1; i <= n; i++) {
        let c = D[prev + i] + g;
        const del = D[row + i - 1] + rgap[i - 1];
        if (del < c) c = del;
        const sub = D[prev + i - 1] + looseCost(ref[i - 1], s, rid[i - 1], sid);
        if (sub < c) c = sub;
        D[row + i] = c;
      }
    }
    out[j] = D[row + n];
  }
  return out;
}

/** The stretch of `said` that stands where the target is, judged by what surrounds it. */
export function locate(said: string, pre: string, targets: string[], post: string): Phone[] {
  const S = parse(said);
  const fwd = prefixCosts(parse(pre), S);
  const bwd = prefixCosts(parse(post).reverse(), [...S].reverse()).reverse(); // bwd[j] = post vs S[j..]
  const T = targets.map(parse);
  let best = Infinity, bi = 0, bj = 0;
  // Edges prefer word boundaries of the system's own output.
  const edge = (k: number) => (k === 0 || k === S.length || S[k].w !== S[k - 1].w || S[k].guess || S[k - 1].guess ? 0 : 0.6);
  // Cheapest finish from each start, to skip hopeless places.
  const finish = new Array(S.length + 1).fill(Infinity);
  for (let j = S.length, m = Infinity; j >= 0; j--) finish[j] = m = Math.min(m, bwd[j] + edge(j));
  const starts = Array.from({ length: S.length + 1 }, (_, i) => i).sort((x, y) => fwd[x] + edge(x) + finish[x] - fwd[y] - edge(y) - finish[y] || x - y);
  for (const i of starts) {
    if (fwd[i] + edge(i) + finish[i] >= best) break;
    for (const t of T) {
      const mid = prefixCosts(t, S.slice(i, i + t.length * 2 + 8));
      for (let j = i; j < i + mid.length; j++) {
        const c = fwd[i] + mid[j - i] + bwd[j] + edge(i) + edge(j) + (j === i ? 1 : 0);
        if (c < best - 1e-9) { best = c; bi = i; bj = j; }
      }
    }
  }
  // Nothing left for the target because it was glued to a word the guesser gets.
  if (bi === bj) return [S[bi - 1], S[bi]].filter((x) => x?.guess).slice(0, 1);
  return S.slice(bi, bj);
}

export function show(ph: Phone[]): string {
  let w = ph[0]?.w ?? 0;
  return ph
    .map((p) => {
      const sp = p.w !== w ? " " : "";
      w = p.w;
      return sp + (p.guess ? `⟦${p.guess}⟧` : (p.s === 2 ? "ˈ" : p.s === 1 ? "ˌ" : "") + p.p);
    })
    .join("");
}
