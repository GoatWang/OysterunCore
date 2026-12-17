// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createConnectivityRandomId } from "../dev/client/connectivity/random-id.mjs";
import { sha256Hex, sha256HexSync } from "../dev/client/connectivity/sha256.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.resolve(repoRoot, "dev/client/web-chat");
const viteNode = path.resolve(webRoot, "node_modules/.bin/vite-node");
const webTestScript = path.resolve(webRoot, "scripts/test-p791-http-secure-context.tsx");

test("P791 pure-JS SHA-256 fallback matches crypto.subtle.digest and Node sha256 byte-for-byte", async () => {
  const vectors = [
    new Uint8Array(0),
    new TextEncoder().encode("abc"),
    new TextEncoder().encode("oysterun-p791-中文-UTF8-測試"),
    new Uint8Array(55).fill(0x61), // boundary: 55 bytes (1 block)
    new Uint8Array(56).fill(0x62), // boundary: 56 bytes (2 blocks)
    new Uint8Array(64).fill(0x63), // boundary: exact 64-byte block
    new Uint8Array(128).map((_, i) => i & 0xff),
    new Uint8Array(65536).map((_, i) => (i * 31 + 7) & 0xff), // 64 KiB bulk payload
  ];

  for (const input of vectors) {
    const expectedNode = createHash("sha256").update(input).digest("hex");
    const subtleHex = await sha256Hex(input, globalThis.crypto);
    const fallbackHex = await sha256Hex(input, { subtle: undefined });
    const syncHex = sha256HexSync(input);

    assert.equal(subtleHex, expectedNode, `subtle mismatch for len=${input.length}`);
    assert.equal(fallbackHex, expectedNode, `fallback mismatch for len=${input.length}`);
    assert.equal(syncHex, expectedNode, `sync mismatch for len=${input.length}`);
  }
});

test("P791 createConnectivityRandomId falls back to getRandomValues when randomUUID is absent", () => {
  const noUuidCrypto = {
    randomUUID: undefined,
    getRandomValues: (buf) => globalThis.crypto.getRandomValues(buf),
  };
  const seen = new Set();
  for (let i = 0; i < 20; i += 1) {
    const id = createConnectivityRandomId(noUuidCrypto);
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(seen.has(id), false);
    seen.add(id);
  }
});

test("P791 connectivity webrtc-logical-transport uses shared sha256 fallback", () => {
  const src = readFileSync(
    path.resolve(repoRoot, "dev/client/connectivity/webrtc-logical-transport.mjs"),
    "utf8"
  );
  assert.ok(src.includes('import { sha256Hex } from "./sha256.mjs";'));
  assert.equal(src.includes("globalThis.crypto.subtle.digest"), false);
});

test("P791 web-chat insecure-HTTP suite passes via vite-node", () => {
  const env = { ...process.env };
  for (const inherited of [
    "OYSTERUN_HOST_ORIGIN",
    "OYSTERUN_CAPABILITY_TOKEN",
    "OYSTERUN_SESSION_ID",
    "OYSTERUN_AGENT_ID",
    "OYSTERUN_PORT",
    "OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH",
    "OYSTERUN_CONFIG_DIR",
  ]) {
    delete env[inherited];
  }
  const result = spawnSync(process.execPath, [viteNode, "--script", webTestScript], {
    cwd: webRoot,
    env,
    encoding: "utf8",
    timeout: 60_000,
    killSignal: "SIGKILL",
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null, `P791 web test signal ${result.signal}`);
  assert.equal(result.status, 0, `P791 web test exited ${result.status}`);
});
