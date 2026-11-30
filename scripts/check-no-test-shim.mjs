// Fails the build if anything from test/ (the fake voice model, test hooks) ended up in a production bundle.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? "dist-pwa";
const MARKERS = ["FAKE_KOKORO_SHIM", "__narrateTest", "narrate-fake-kokoro"];
const hits = [];
const walk = (d) => {
  for (const name of readdirSync(d)) {
    const p = path.join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|mjs|html|json|webmanifest)$/.test(name) || name.includes("fake")) {
      if (name.includes("fake")) hits.push(`${p} (file name)`);
      const text = readFileSync(p, "utf8");
      for (const m of MARKERS) if (text.includes(m)) hits.push(`${p} contains ${m}`);
    }
  }
};
walk(dir);
if (hits.length) {
  console.error(`[narrate] test shim found in ${dir}:\n  ${hits.join("\n  ")}`);
  process.exit(1);
}
console.log(`[narrate] ${dir} is free of test shims`);
