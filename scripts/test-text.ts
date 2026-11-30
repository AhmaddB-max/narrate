/** Sanity checks for inline cleaning and sentence splitting. Run: npx tsx scripts/test-text.ts */
import { cleanInline } from "../lib/pdf/inline";
import { splitSentences } from "../lib/text/sentences";

let failed = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `\n    got:  ${JSON.stringify(got)}\n    want: ${JSON.stringify(want)}`}`);
}
const c = () => ({ citations: 0, superscripts: 0, links: 0 });

check("author-year group", cleanInline("Trees grow slowly (see Smith, 2019; Jones & Lee, 2020a, pp. 12–14).", c()), "Trees grow slowly.");
check("bracket numeric", cleanInline("This is well known [1, 3–5] and widely cited [12].", c()), "This is well known and widely cited.");
check("et al.", cleanInline("as shown before (Smith et al. 2019), the effect holds.", c()), "as shown before, the effect holds.");
check("narrative year", cleanInline("Grant (2004) describes them well.", c()), "Grant describes them well.");
check("keeps ordinary parentheses", cleanInline("Some things (e.g., trees and rocks) last.", c()), "Some things (e.g., trees and rocks) last.");
check("keeps year in prose", cleanInline("In 1999 (the year of the storm) the lamp failed.", c()), "In 1999 (the year of the storm) the lamp failed.");
check("glued footnote", cleanInline("He lit the lamp.12 Then he slept.", c()), "He lit the lamp. Then he slept.");
check("url removed", cleanInline("See https://example.com/x for more.", c()), "See for more.");
check("abbreviations", splitSentences("Dr. Smith went to Washington. He arrived at 5 p.m. and left."), [
  "Dr. Smith went to Washington.",
  "He arrived at 5 p.m. and left.",
]);
check("initials", splitSentences("J. R. R. Tolkien wrote it. It sold well."), ["J. R. R. Tolkien wrote it.", "It sold well."]);
check("quotes", splitSentences("“Stop!” she said. He did."), ["“Stop!” she said.", "He did."]);
const long = "word ".repeat(120).trim() + ", and more words to finish; then the tail end of it.";
check("long sentence is split", splitSentences(long).every((s) => s.length <= 330), true);
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
