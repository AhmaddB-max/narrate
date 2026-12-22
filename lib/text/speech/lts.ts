/**
 * Letter-to-sound model for words no dictionary has: names, coinages, old
 * spellings. A small transformer (5 layers) that gives every letter its sound,
 * trained outside the app on misaki's and CMUdict's 450,000 words; weights are
 * stored as small whole numbers. Runs in plain JavaScript, a few milliseconds
 * a word.
 */
import { PRIMARY } from "./phones";

const LETTERS = "abcdefghijklmnopqrstuvwxyz'-^$";

interface Matrix {
  rows: number;
  cols: number;
  w: Float32Array;
}
interface Layer {
  qkv: Matrix;
  qkvB: Float32Array;
  o: Matrix;
  oB: Float32Array;
  f1: Matrix;
  f1B: Float32Array;
  f2: Matrix;
  f2B: Float32Array;
  n1: Matrix;
  n2: Matrix;
  rel: Matrix;
}

/** Base64 → bytes, without atob's detour through strings. */
function bytes(b64: string): Uint8Array {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const lut = new Uint8Array(128);
  for (let i = 0; i < 64; i++) lut[A.charCodeAt(i)] = i;
  const len = b64.replace(/=+$/, "").length;
  const out = new Uint8Array((len * 3) >> 2);
  for (let i = 0, j = 0; i < len; i += 4) {
    const n = (lut[b64.charCodeAt(i)] << 18) | (lut[b64.charCodeAt(i + 1)] << 12) | ((lut[b64.charCodeAt(i + 2)] ?? 0) << 6) | (lut[b64.charCodeAt(i + 3)] ?? 0);
    out[j++] = n >> 16;
    if (j < out.length) out[j++] = (n >> 8) & 255;
    if (j < out.length) out[j++] = n & 255;
  }
  return out;
}

export class LetterToSound {
  private readonly labels: string[];
  private readonly primaries: Uint8Array;
  private readonly d: number;
  private readonly heads: number;
  private readonly emb: Matrix;
  private readonly accent: Matrix;
  private readonly layers: Layer[] = [];
  private readonly norm: Matrix;
  private readonly out: Matrix;
  private readonly outB: Float32Array;

  /**
   * Data: a JSON header line {labels, d, heads, layers, shapes, bits}, then the
   * weights in base64: per matrix row a float32 scale, then packed integers.
   */
  constructor(data: string) {
    const nl = data.indexOf("\n");
    const head = JSON.parse(data.slice(0, nl)) as { labels: string; d: number; heads: number; layers: number; bits: number };
    this.labels = head.labels.split("|");
    this.primaries = Uint8Array.from(this.labels, (l) => (l.includes(PRIMARY) ? 1 : 0));
    this.d = head.d;
    this.heads = head.heads;
    const buf = bytes(data.slice(nl + 1));
    const view = new DataView(buf.buffer);
    let at = 0;
    const floats = (rows: number, cols: number): Matrix => {
      const w = new Float32Array(rows * cols);
      for (let i = 0; i < w.length; i++, at += 4) w[i] = view.getFloat32(at, true);
      return { rows, cols, w };
    };
    /** Rows of signed `bits`-bit integers, each with its own scale. */
    const packed = (rows: number, cols: number): Matrix => {
      const w = new Float32Array(rows * cols);
      const half = 1 << (head.bits - 1);
      const mask = (1 << head.bits) - 1;
      for (let r = 0; r < rows; r++) {
        const scale = view.getFloat32(at, true);
        at += 4;
        let acc = 0;
        let have = 0;
        for (let c = 0; c < cols; c++) {
          while (have < head.bits) {
            acc |= buf[at++] << have;
            have += 8;
          }
          w[r * cols + c] = ((acc & mask) - half) * scale;
          acc >>= head.bits;
          have -= head.bits;
        }
      }
      return { rows, cols, w };
    };
    const d = head.d;
    if (d % 4) throw new Error("letter model width must be a multiple of 4");
    const f = 2 * d + 64;
    this.emb = floats(32, d);
    this.accent = floats(2, d);
    for (let l = 0; l < head.layers; l++) {
      this.layers.push({
        qkv: packed(3 * d, d), qkvB: floats(1, 3 * d).w,
        o: packed(d, d), oB: floats(1, d).w,
        f1: packed(f, d), f1B: floats(1, f).w,
        f2: packed(d, f), f2B: floats(1, d).w,
        n1: floats(2, d), n2: floats(2, d), rel: floats(head.heads, 31),
      });
    }
    this.norm = floats(2, d);
    this.out = packed(this.labels.length, d);
    this.outB = floats(1, this.labels.length).w;
  }

  /** Row lengths are multiples of 4 (checked in the constructor). */
  private linear(x: Float32Array, n: number, m: Matrix, b: Float32Array): Float32Array {
    const { rows, cols, w } = m;
    const y = new Float32Array(n * rows);
    for (let t = 0; t < n; t++) {
      const xo = t * cols;
      for (let r = 0; r < rows; r++) {
        const wo = r * cols;
        // Four running sums: about three times faster than one in every engine.
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        let s3 = 0;
        for (let c = 0; c < cols; c += 4) {
          s0 += w[wo + c] * x[xo + c];
          s1 += w[wo + c + 1] * x[xo + c + 1];
          s2 += w[wo + c + 2] * x[xo + c + 2];
          s3 += w[wo + c + 3] * x[xo + c + 3];
        }
        y[t * rows + r] = b[r] + s0 + s1 + s2 + s3;
      }
    }
    return y;
  }

  private layerNorm(x: Float32Array, n: number, m: Matrix): Float32Array {
    const d = this.d;
    const y = new Float32Array(x.length);
    for (let t = 0; t < n; t++) {
      let mean = 0;
      for (let k = 0; k < d; k++) mean += x[t * d + k];
      mean /= d;
      let v = 0;
      for (let k = 0; k < d; k++) v += (x[t * d + k] - mean) ** 2;
      const s = 1 / Math.sqrt(v / d + 1e-5);
      for (let k = 0; k < d; k++) y[t * d + k] = (x[t * d + k] - mean) * s * m.w[k] + m.w[d + k];
    }
    return y;
  }

  private forward(word: string, gb: boolean): Float32Array {
    const d = this.d;
    const H = this.heads;
    const hd = d / H;
    const ids = [...("^" + word + "$")].map((c) => LETTERS.indexOf(c) + 1);
    const n = ids.length;
    const x = new Float32Array(n * d);
    for (let t = 0; t < n; t++) for (let k = 0; k < d; k++) x[t * d + k] = this.emb.w[ids[t] * d + k] + this.accent.w[(gb ? d : 0) + k];
    for (const L of this.layers) {
      const q = this.linear(this.layerNorm(x, n, L.n1), n, L.qkv, L.qkvB);
      const mix = new Float32Array(n * d);
      const a = new Float32Array(n);
      for (let h = 0; h < H; h++) {
        for (let t = 0; t < n; t++) {
          let top = -Infinity;
          for (let s = 0; s < n; s++) {
            let v = 0;
            const qo = t * 3 * d + h * hd;
            const ko = s * 3 * d + d + h * hd;
            for (let k = 0; k < hd; k++) v += q[qo + k] * q[ko + k];
            v = v / Math.sqrt(hd) + L.rel.w[h * 31 + Math.max(-15, Math.min(15, s - t)) + 15];
            a[s] = v;
            if (v > top) top = v;
          }
          let sum = 0;
          for (let s = 0; s < n; s++) sum += a[s] = Math.exp(a[s] - top);
          for (let s = 0; s < n; s++) {
            const p = a[s] / sum;
            const vo = s * 3 * d + 2 * d + h * hd;
            for (let k = 0; k < hd; k++) mix[t * d + h * hd + k] += p * q[vo + k];
          }
        }
      }
      const o = this.linear(mix, n, L.o, L.oB);
      for (let k = 0; k < x.length; k++) x[k] += o[k];
      const f = this.linear(this.layerNorm(x, n, L.n2), n, L.f1, L.f1B);
      for (let k = 0; k < f.length; k++) if (f[k] < 0) f[k] = 0;
      const g = this.linear(f, n, L.f2, L.f2B);
      for (let k = 0; k < x.length; k++) x[k] += g[k];
    }
    return this.linear(this.layerNorm(x, n, this.norm), n, this.out, this.outB);
  }

  /** Best sounds for a lower-case word (a–z and apostrophes), with exactly one main stress. */
  say(word: string, gb: boolean): string {
    if (!word) return "";
    if (word.length > 30) return this.say(word.slice(0, 30), gb) + this.say(word.slice(30), gb);
    const y = this.forward(word, gb);
    const N = this.labels.length;
    const n = word.length;
    const plain = new Int32Array(n);
    const stressed = new Int32Array(n);
    let at = 0;
    let bestGain = -Infinity;
    for (let i = 0; i < n; i++) {
      let a = -1;
      let b = -1;
      const o = (i + 1) * N;
      for (let k = 0; k < N; k++) {
        if (this.primaries[k]) {
          if (b < 0 || y[o + k] > y[o + b]) b = k;
        } else if (a < 0 || y[o + k] > y[o + a]) a = k;
      }
      plain[i] = a;
      stressed[i] = b;
      const gain = y[o + b] - y[o + a];
      if (gain > bestGain) {
        bestGain = gain;
        at = i;
      }
    }
    let r = "";
    for (let i = 0; i < n; i++) r += this.labels[i === at ? stressed[i] : plain[i]];
    return r;
  }
}
