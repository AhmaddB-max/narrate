// Copies pdf.js runtime assets into /public so they're served as static files:
//   - the parser worker (avoids bundler-specific worker handling)
//   - standard font data (accurate text metrics for the 14 base PDF fonts)
//   - CMaps (needed to extract text from many CJK PDFs)
//   - English OCR language data for scanned PDFs
import { cpSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
try {
  const pkgDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const pub = path.join(process.cwd(), "public");
  const assets = path.join(pub, "pdfjs");
  if (!existsSync(assets)) mkdirSync(assets, { recursive: true });
  copyFileSync(path.join(pkgDir, "build", "pdf.worker.min.mjs"), path.join(pub, "pdf.worker.min.js"));
  cpSync(path.join(pkgDir, "standard_fonts"), path.join(assets, "standard_fonts"), { recursive: true });
  cpSync(path.join(pkgDir, "cmaps"), path.join(assets, "cmaps"), { recursive: true });
  // English OCR data, so scanned PDFs can be recognised without fetching from another host.
  try {
    const tess = path.dirname(require.resolve("@tesseract.js-data/eng/package.json"));
    mkdirSync(path.join(pub, "tessdata"), { recursive: true });
    copyFileSync(path.join(tess, "4.0.0_best_int", "eng.traineddata.gz"), path.join(pub, "tessdata", "eng.traineddata.gz"));
  } catch {
    /* optional */
  }
  console.log("[narrate] pdf.js worker, fonts, cmaps and OCR data copied to public/");
} catch (err) {
  console.warn("[narrate] Could not copy pdf.js assets:", err?.message ?? err);
}
