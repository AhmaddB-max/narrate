// Serves Narrate on your local network so a phone on the same Wi-Fi can open it.
// Usage: npm run phone   (builds first if needed, then prints a URL and a QR code)
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import qrcode from "qrcode-terminal";

const port = Number(process.env.PORT) || 3000;

function lanAddress() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) candidates.push({ name, address: a.address });
    }
  }
  // Prefer Wi-Fi/Ethernet (en0, en1, wlan0, eth0) over VPN and bridge interfaces.
  candidates.sort((a, b) => Number(/^(en|wl|eth)/.test(b.name)) - Number(/^(en|wl|eth)/.test(a.name)));
  return candidates[0]?.address;
}

if (!existsSync(".next/BUILD_ID")) {
  console.log("Building Narrate (first run only)…\n");
  const r = spawnSync("npx", ["next", "build"], { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const server = spawn("npx", ["next", "start", "-H", "0.0.0.0", "-p", String(port)], {
  stdio: ["inherit", "pipe", "inherit"],
  shell: process.platform === "win32",
});
let announced = false;
server.stdout.on("data", (chunk) => {
  process.stdout.write(chunk);
  if (announced || !/ready/i.test(String(chunk))) return;
  announced = true;
  const ip = lanAddress();
  console.log(`\n  On this computer:  http://localhost:${port}`);
  if (ip) {
    const url = `http://${ip}:${port}`;
    console.log(`  On your phone:     ${url}   (same Wi-Fi network)\n`);
    qrcode.generate(url, { small: true });
    console.log("  Scan the code with your phone's camera. If macOS asks whether to accept incoming connections, choose Allow.");
    console.log("  Press Ctrl+C to stop.\n");
  } else {
    console.log("  No Wi-Fi/Ethernet address found, so only this computer can open Narrate.\n");
  }
});
server.on("exit", (code) => process.exit(code ?? 0));
process.on("SIGINT", () => server.kill("SIGINT"));
