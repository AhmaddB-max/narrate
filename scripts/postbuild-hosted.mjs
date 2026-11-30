// Trims the hosted build to what a Claude-hosted page can and should serve:
//  - pdf.js CMaps/standard fonts and OCR data (types the host won't serve, or not needed)
//  - the on-device narrator (its model can't be downloaded inside a Claude page)
import { readdirSync, rmSync } from "node:fs";
rmSync("dist-artifact/pdfjs", { recursive: true, force: true });
rmSync("dist-artifact/tessdata", { recursive: true, force: true });
rmSync("dist-artifact/icons", { recursive: true, force: true });
for (const f of readdirSync("dist-artifact/assets")) {
  if (/^(kokoro\.worker-.*\.js|ort-wasm.*\.wasm)$/.test(f)) rmSync(`dist-artifact/assets/${f}`);
}
console.log("[narrate] hosted build ready in dist-artifact/");
