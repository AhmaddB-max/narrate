/**
 * Today's browser path: Narrate's text preparation (lib/text/pronounce) →
 * kokoro-js's own text clean-up and espeak-ng phonemes, exactly as shipped.
 * kokoro-js doesn't export its phonemizer, so its function is lifted out of the
 * installed file unchanged (only the model import is dropped).
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { speakable } from "../../../lib/text/pronounce";

const require = createRequire(path.resolve("package.json"));
const dist = path.resolve("node_modules/kokoro-js/dist/kokoro.js");

let fn: Promise<(text: string, lang?: string) => Promise<string>> | null = null;
function kokoroPhonemize() {
  fn ??= (async () => {
    let src = readFileSync(dist, "utf8");
    const name = src.match(/async function (\w+)\(e,a="a",t=!0\)/)?.[1];
    if (!name) throw new Error("kokoro-js changed: its phonemize function wasn't found.");
    src = src
      .replace(/^import\{[^}]*\}from"@huggingface\/transformers";/, "const e=null,a=null,t=null,r=null,n=null;")
      .replace('from"phonemizer"', `from${JSON.stringify(pathToFileURL(require.resolve("phonemizer")).href)}`)
      .replace(/export\{[^}]*\};?/, "");
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "voice-exam-")), "kokoro-phonemize.mjs");
    writeFileSync(file, `${src}\nexport { ${name} as phonemize };\n`);
    return (await import(pathToFileURL(file).href)).phonemize;
  })();
  return fn;
}

export const name = "web (Narrate + kokoro-js/espeak-ng)";
export async function phonemize(text: string) {
  const say = await kokoroPhonemize();
  return { phonemes: await say(speakable(text, "web").spoken, "a") };
}
