// Checks the app's Swift copy of the passage logic against the website's TypeScript.
//
//   node scripts/test-native-logic.mjs [text file] [folder with real passages]
//
// Exports test vectors (scripts/native-vectors.ts), compiles the Foundation-only Swift files
// with their test (native/narrate-audio/tests/Logic/main.swift) and runs it. Uses `swiftc`
// (on a Mac: comes with Xcode). Without one, set NARRATE_SWIFT_BUILD to a module that exports
// build({ sources, out, module, flags }) and run(program, args, mounts), e.g. around the Swift
// compiler built for WebAssembly.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const plugin = path.join(root, "native/narrate-audio");
const work = mkdtempSync(path.join(os.tmpdir(), "narrate-logic-"));
const sources = [
  ...["Passages.swift", "BookPlan.swift", "TextTools.swift"].map((f) => path.join(plugin, "ios/Sources/NarrateAudioPlugin", f)),
  path.join(plugin, "tests/Logic/main.swift"),
];
let code = 1;
try {
  execFileSync("npx", ["tsx", path.join(root, "scripts/native-vectors.ts"), work, ...process.argv.slice(2)], { cwd: root, stdio: "inherit" });
  console.log(`${readdirSync(work).length} files of vectors\n`);
  const program = path.join(work, "logic");
  if (process.env.NARRATE_SWIFT_BUILD) {
    const { build, run } = await import(path.resolve(process.env.NARRATE_SWIFT_BUILD));
    if (await build({ sources, out: program, module: "Logic", flags: ["-O"] })) {
      const r = await run(program, ["/vec"], { "/vec": work });
      process.stdout.write(r.output);
      code = r.exitCode;
    }
  } else if (spawnSync("swiftc", ["--version"]).status === 0) {
    execFileSync("swiftc", ["-swift-version", "5", "-O", "-o", program, ...sources], { stdio: "inherit" });
    code = spawnSync(program, [work], { stdio: "inherit" }).status ?? 1;
  } else console.error("No Swift compiler here (swiftc). Run this on the Mac, or set NARRATE_SWIFT_BUILD.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(code);
