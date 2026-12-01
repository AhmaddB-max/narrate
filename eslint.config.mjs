import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...nextVitals,
  ...nextTs,
  { ignores: [".next/**", "node_modules/**", "public/**", "scripts/**", "dist-artifact/**", "dist-pwa/**", "dist-pwa-fake/**", "dist-ios/**", "ios/**", "native/**", "test-results/**", "artifact/**/*.html", "next-env.d.ts"] },
];
export default config;
