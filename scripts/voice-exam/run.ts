/**
 * Pronunciation exam: how close is a phonemizer to a careful human reader?
 *
 *   npx tsx scripts/voice-exam/run.ts --exam <exam.jsonl> --adapter <web|fluidaudio|misaki|./my-adapter.ts>
 *     [--out results.json] [--only cat,cat] [--errors 20] [--clean] [--align] [--against old-results.json]
 *
 * An adapter is a module exporting `phonemize(text)` (or a default function) that
 * returns `{ phonemes, tokens? }`, now or as a promise; tokens are
 * `{ start, end, phonemes }` with character offsets into `text`. See README.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cleanInline, normalizeUnicode } from "../../lib/pdf/inline";
import { grade, locate, parse, show, type Grade } from "./compare";

export interface Token { start: number; end: number; phonemes: string | null }
export interface Spoken { phonemes: string; tokens?: Token[] }
interface Item {
  id: string; cat: string; text: string; start: number; end: number; target: string;
  accept: string[]; minor?: string[]; reject?: string[]; pre: string; post: string; f?: number;
}
export interface Result { id: string; cat: string; text: string; target: string; said: string; want: string; grade: Grade; other?: boolean; f?: number }

const args = process.argv.slice(2);
const opt = (n: string) => { const i = args.indexOf(`--${n}`); return i < 0 ? undefined : args[i + 1]; };
const has = (n: string) => args.includes(`--${n}`);

async function main() {
  const examFile = opt("exam") ?? process.env.VOICE_EXAM;
  const which = opt("adapter");
  if (!examFile || !which) {
    console.error("usage: npx tsx scripts/voice-exam/run.ts --exam <exam.jsonl> --adapter <web|fluidaudio|misaki|path.ts> [--out file] [--only a,b] [--errors n] [--clean] [--align] [--against file]");
    process.exit(1);
  }
  const file = /^[a-z]+$/.test(which) ? path.join(__dirname, "adapters", `${which}.ts`) : path.resolve(which);
  const mod = await import(pathToFileURL(file).href);
  const m = mod.phonemize || typeof mod.default === "function" ? mod : (mod.default ?? mod);
  const say = (m.phonemize ?? m.default) as (t: string) => Spoken | Promise<Spoken>;
  const only = opt("only")?.split(",");
  const items = readFileSync(examFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Item).filter((i) => !only || only.includes(i.cat));

  const cache = new Map<string, Spoken>();
  const failures: string[] = [];
  const results: Result[] = [];
  let ms = 0, byOffset = 0;
  for (const it of items) {
    let s = cache.get(it.text);
    if (!s) {
      // --clean: first what the PDF importer already does to every paragraph.
      const text = has("clean") ? cleanInline(normalizeUnicode(it.text), { citations: 0, superscripts: 0, links: 0 }) : it.text;
      const t0 = performance.now();
      try { s = await say(text); } catch (e) { failures.push(`${it.id}: ${e instanceof Error ? e.message : e}`); s = { phonemes: "" }; }
      ms += performance.now() - t0;
      cache.set(it.text, s);
    }
    // Offsets are used when tokens cover the target exactly; a token that reaches further
    // ("open-eyed" for "eyed", "day." for "day") is cut by lining the sounds up instead.
    const inside = (from: number, to: number) => /[\p{L}\p{N}$€£%°]/u.test(it.text.slice(from, to));
    const mine = has("clean") || has("align") ? [] : (s.tokens ?? []).filter((t) => t.end > it.start && t.start < it.end).sort((x, y) => x.start - y.start);
    const exact = mine.length > 0 && !inside(mine[0].start, it.start) && !inside(it.end, mine[mine.length - 1].end) && !inside(it.start, mine[0].start) && !inside(mine[mine.length - 1].end, it.end);
    if (exact) byOffset++;
    const heard = exact ? parse(mine.map((t) => t.phonemes ?? "").join(" ")) : locate(s.phonemes, it.pre, it.accept.slice(0, 8), it.post);
    const g = grade(heard, it.accept, it.minor, it.reject);
    results.push({ id: it.id, cat: it.cat, text: it.text, target: it.target, said: show(heard), want: it.accept[0], grade: g.grade, ...(g.otherReading ? { other: true } : {}), ...(it.f ? { f: it.f } : {}) });
  }

  // ── Table ────────────────────────────────────────────────────────────────
  const old = opt("against") ? new Map((JSON.parse(readFileSync(opt("against")!, "utf8")).results as Result[]).map((r) => [r.id, r])) : null;
  const good = (r: Result) => r.grade === "ok" || r.grade === "minor";
  const cats = [...new Set(results.map((r) => r.cat))];
  const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : "–").padStart(6);
  console.log(`\n${m.name ?? which}   ${results.length} answers, ${cache.size} texts, ${(ms / Math.max(1, cache.size)).toFixed(1)} ms per text${byOffset ? `, ${byOffset} found by offsets` : ""}`);
  console.log(`\n${"category".padEnd(16)}${"n".padStart(6)}${"right%".padStart(8)}${old ? "before%".padStart(9) : ""}${"exact".padStart(7)}${"minor".padStart(7)}${"stress".padStart(8)}${"wrong".padStart(7)}${"other*".padStart(8)}${"silent".padStart(8)}${"guessed".padStart(9)}`);
  const row = (name: string, rs: Result[]) => {
    const c = (g: Grade) => rs.filter((r) => r.grade === g).length;
    const known = rs.filter((r) => r.grade !== "guessed");
    const o = old ? rs.map((r) => old.get(r.id)).filter((r): r is Result => !!r && r.grade !== "guessed") : [];
    console.log(`${name.padEnd(16)}${String(rs.length).padStart(6)}${pct(known.filter(good).length, known.length).padStart(8)}${old ? pct(o.filter(good).length, o.length).padStart(9) : ""}${String(c("ok")).padStart(7)}${String(c("minor")).padStart(7)}${String(c("stress")).padStart(8)}${String(c("wrong")).padStart(7)}${String(rs.filter((r) => r.other).length).padStart(8)}${String(c("missing")).padStart(8)}${String(c("guessed")).padStart(9)}`);
  };
  for (const c of cats) row(c, results.filter((r) => r.cat === c));
  console.log("-".repeat(75));
  const running = results.filter((r) => r.cat.startsWith("running"));
  const rest = results.filter((r) => !r.cat.startsWith("running"));
  if (rest.length && running.length) row("all but running", rest);
  // Every category counts the same, however many questions it has.
  const macro = cats.map((c) => { const k = results.filter((r) => r.cat === c && r.grade !== "guessed"); return k.length ? k.filter(good).length / k.length : NaN; }).filter((x) => !Number.isNaN(x));
  console.log(`average over categories: ${((100 * macro.reduce((a, b) => a + b, 0)) / macro.length).toFixed(1)}% right`);
  const common = results.filter((r) => r.cat === "common-words" && r.grade !== "guessed");
  if (common.length) {
    const sum = (rs: Result[]) => rs.reduce((a, r) => a + (r.f ?? 0), 0);
    console.log(`common words weighted by how often they occur: ${((100 * sum(common.filter(good))) / sum(common)).toFixed(2)}% right`);
  }
  if (running.length) {
    const bad = running.filter((r) => r.grade === "wrong" || r.grade === "stress" || r.grade === "missing").length;
    const g = running.filter((r) => r.grade === "guessed").length;
    console.log(`running text: ${bad} audible mistakes in ${running.length} words = one every ${bad ? Math.round(running.length / bad) : "∞"} words${g ? `; ${g} more words left to the guesser` : ""}`);
  }
  console.log("* other = a real pronunciation of that spelling, but not the one meant here (counted inside wrong)");
  const n = Number(opt("errors") ?? 0);
  if (n) for (const c of cats) {
    const bad = results.filter((r) => r.cat === c && !good(r) && r.grade !== "guessed").slice(0, n);
    if (bad.length) console.log(`\n${c}\n` + bad.map((r) => `  ${r.grade.padEnd(7)} ${r.target}: says ${r.said || "(nothing)"} — should be ${r.want}   «${r.text.slice(0, 90)}»`).join("\n"));
  }
  if (failures.length) console.log(`\n${failures.length} texts made the phonemizer fail:\n  ${failures.slice(0, 10).join("\n  ")}`);
  if (opt("out")) writeFileSync(opt("out")!, JSON.stringify({ name: m.name ?? which, when: new Date().toISOString(), results, phonemes: Object.fromEntries([...cache].map(([t, v]) => [t, v.phonemes])) }));
  process.exit(0);
}
void main();
