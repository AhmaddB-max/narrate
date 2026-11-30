import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // pdf.js ships an optional "canvas" dependency for Node; it is never needed in the browser.
  turbopack: {
    resolveAlias: { canvas: { browser: "./lib/empty-module.ts" } },
  },
  webpack: (config) => {
    config.resolve.alias = { ...(config.resolve.alias ?? {}), canvas: false };
    return config;
  },
};

export default nextConfig;
