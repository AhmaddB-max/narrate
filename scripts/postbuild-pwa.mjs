// GitHub Pages: serve files as-is (no Jekyll processing) and route unknown paths to the app.
import { copyFileSync, writeFileSync } from "node:fs";
writeFileSync("dist-pwa/.nojekyll", "");
copyFileSync("dist-pwa/index.html", "dist-pwa/404.html");
console.log("[narrate] offline app ready in dist-pwa/");
