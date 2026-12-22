/** Reference: Misaki (Kokoro's own front end) with spaCy. Needs the voice lab: REF_PY=<folder with ref.py>. */
import { spawn } from "node:child_process";
import readline from "node:readline";

const dir = process.env.REF_PY ?? "/home/claude/lab";
const py = `
import sys, json
sys.path.insert(0, ${JSON.stringify(dir)})
from ref import g2p
for line in sys.stdin:
    t = json.loads(line)
    try:
        p, ts = g2p(t)
        out = []; pos = 0
        for k in ts:
            i = t.find(k.text, pos)
            if i < 0: i = pos
            out.append({"start": i, "end": i + len(k.text), "phonemes": k.phonemes}); pos = i + len(k.text)
        r = {"phonemes": p, "tokens": out}
    except Exception as e:
        r = {"phonemes": ""}
    print(json.dumps(r), flush=True)
`;
type Spoken = { phonemes: string; tokens?: { start: number; end: number; phonemes: string | null }[] };
let ask: ((t: string) => Promise<Spoken>) | null = null;
function start() {
  const child = spawn("python3", ["-c", py], { stdio: ["pipe", "pipe", "ignore"] });
  const waiting: ((s: Spoken) => void)[] = [];
  readline.createInterface({ input: child.stdout }).on("line", (l) => l.startsWith('{') && waiting.shift()?.(JSON.parse(l)));
  child.on("exit", () => waiting.splice(0).forEach((f) => f({ phonemes: "" })));
  child.unref();
  return (t: string) => new Promise<Spoken>((res) => { waiting.push(res); child.stdin.write(JSON.stringify(t) + "\n"); });
}
export const name = "misaki + spaCy (reference, not used by the app)";
export async function phonemize(text: string) {
  ask ??= start();
  return ask(text);
}
