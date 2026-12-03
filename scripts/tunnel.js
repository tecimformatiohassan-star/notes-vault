#!/usr/bin/env node
/**
 * Instant public link for the local server, no account needed.
 *
 *   npm run tunnel
 *
 * Downloads the cloudflared binary on first use, opens a Quick Tunnel to
 * http://localhost:PORT and prints the https://<random>.trycloudflare.com URL.
 * The link lives as long as this process and the server stay running.
 */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = process.env.PORT || 4173;
const TOOLS_DIR = path.join(__dirname, '..', '.tools');
const IS_WINDOWS = process.platform === 'win32';
const BIN = path.join(TOOLS_DIR, IS_WINDOWS ? 'cloudflared.exe' : 'cloudflared');

function releaseUrl() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (IS_WINDOWS) return `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-${arch}.exe`;
  if (process.platform === 'darwin') return `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-${arch}`;
  return `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`;
}

async function ensureBinary() {
  const fromPath = process.env.CLOUDFLARED_PATH;
  if (fromPath && fs.existsSync(fromPath)) return fromPath;
  if (fs.existsSync(BIN)) return BIN;

  fs.mkdirSync(TOOLS_DIR, { recursive: true });
  const url = releaseUrl();
  console.log(`[tunnel] Downloading cloudflared…\n         ${url}`);

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(BIN, buf);
  if (!IS_WINDOWS) fs.chmodSync(BIN, 0o755);
  console.log(`[tunnel] Saved to ${BIN} (${(buf.length / 1e6).toFixed(1)} MB).`);
  return BIN;
}

(async () => {
  const bin = await ensureBinary();
  console.log(`[tunnel] Exposing http://localhost:${PORT} — look for the trycloudflare.com URL below.`);

  const child = spawn(
    bin,
    ['tunnel', '--url', `http://localhost:${PORT}`, '--no-autoupdate'],
    { stdio: 'inherit' },
  );

  child.on('exit', (code) => process.exit(code ?? 0));
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => child.kill(sig));
  }
})().catch((error) => {
  console.error(`[tunnel] ${error.message}`);
  process.exit(1);
});
