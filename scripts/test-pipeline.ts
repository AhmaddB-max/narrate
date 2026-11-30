/**
 * Runs the PDF cleaning pipeline in Node against a PDF and prints what a
 * listener would hear. Usage: npm run test:pipeline -- path/to/book.pdf
 */
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractAllPages } from "../lib/pdf/extract";
import { cleanDocument } from "../lib/pdf/clean";

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Pass a PDF path");
  const data = new Uint8Array(readFileSync(file));
  const doc = await pdfjs.getDocument({ data, useSystemFonts: false, isEvalSupported: false }).promise;
  const meta = (await doc.getMetadata().catch(() => null)) as { info?: Record<string, string> } | null;
  const t0 = performance.now();
  const pages = await extractAllPages(doc as never);
  const result = cleanDocument(pages, {
    fileName: file.split("/").pop() ?? "book.pdf",
    metadataTitle: meta?.info?.Title,
    metadataAuthor: meta?.info?.Author,
  });
  const ms = Math.round(performance.now() - t0);
  console.log(`Title: ${result.title}  |  Author: ${result.author ?? "—"}  |  ${pages.length} pages in ${ms}ms`);
  console.log("Report:", JSON.stringify(result.report));
  console.log("Warnings:", result.warnings);
  for (const ch of result.chapters) {
    console.log(`\n=== ${ch.title} ${ch.included ? "" : `[EXCLUDED: ${ch.excludedReason}]`} (p.${ch.startPage}, ${ch.blocks.length} blocks)`);
    if (process.argv.includes("--full") || ch.included) {
      for (const b of ch.blocks) console.log(`${b.kind === "heading" ? "#" : " "} [p${b.page}] ${b.text}`);
    }
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
