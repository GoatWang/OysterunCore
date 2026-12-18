// R1027-OW24: static Brotli uses a moderate quality, and content-hashed
// web-chat assets are compressed once per Host process.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { get as httpGet } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants,
  gunzipSync,
} from "node:zlib";

import {
  ROUTEC_STATIC_BROTLI_QUALITY,
  ROUTEC_STATIC_ENCODED_CACHE_MAX_BYTES,
  clearRouteCStaticEncodedCache,
  encodeRouteCStaticBody,
  getRouteCStaticEncodedCacheStats,
} from "./routec-static-encoding.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const distRoot = join(repoRoot, "dev/client/web-chat/dist");

function sampleText(bytes) {
  const words = ["session", "oysterun", "matrix", "render", "const", "function", "return", "=>"];
  let text = "";
  for (let index = 0; text.length < bytes; index += 1) {
    text += `${words[index % words.length]}${index % 97} `;
  }
  return Buffer.from(text.slice(0, bytes), "utf8");
}

test("Brotli uses the R1027-OW24 quality and decompresses byte-identical", () => {
  clearRouteCStaticEncodedCache();
  const raw = sampleText(400_000);
  const encoded = encodeRouteCStaticBody(raw, "br");
  assert.equal(ROUTEC_STATIC_BROTLI_QUALITY, 5);
  const expected = brotliCompressSync(raw, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 5,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
  assert.deepEqual(encoded, expected);
  assert.notDeepEqual(encoded, brotliCompressSync(raw), "must not use the default quality 11");
  assert.deepEqual(brotliDecompressSync(encoded), raw);
  assert.deepEqual(gunzipSync(encodeRouteCStaticBody(raw, "gzip")), raw);
  assert.throws(() => encodeRouteCStaticBody(raw, "deflate"), /Unsupported/);
  assert.deepEqual(getRouteCStaticEncodedCacheStats(), { entries: 0, bytes: 0 });
});

test("a cache key reuses the encoded bytes; no cache key compresses every time", () => {
  clearRouteCStaticEncodedCache();
  const first = sampleText(50_000);
  const changed = Buffer.from(first.toString("utf8").replace(/session/g, "SESSION"), "utf8");

  const cached = encodeRouteCStaticBody(first, "br", { cacheKey: "assets/a-AAAAAAAA.js" });
  const hit = encodeRouteCStaticBody(changed, "br", { cacheKey: "assets/a-AAAAAAAA.js" });
  assert.equal(hit, cached, "a cache hit returns the stored bytes without compressing again");
  assert.deepEqual(brotliDecompressSync(hit), first);

  const gzip = encodeRouteCStaticBody(first, "gzip", { cacheKey: "assets/a-AAAAAAAA.js" });
  assert.deepEqual(gunzipSync(gzip), first, "each encoding has its own entry");
  assert.equal(getRouteCStaticEncodedCacheStats().entries, 2);

  const uncachedA = encodeRouteCStaticBody(first, "br");
  const uncachedB = encodeRouteCStaticBody(changed, "br");
  assert.notEqual(uncachedA, uncachedB);
  assert.deepEqual(brotliDecompressSync(uncachedB), changed);
  assert.equal(getRouteCStaticEncodedCacheStats().entries, 2);
});

test("the encoded cache stays within its byte bound", () => {
  clearRouteCStaticEncodedCache();
  const chunk = 4 * 1024 * 1024;
  const keys = [];
  for (let index = 0; index < 10; index += 1) {
    keys.push(`assets/random-${index}.js`);
    encodeRouteCStaticBody(randomBytes(chunk), "gzip", { cacheKey: keys[index] });
  }
  const stats = getRouteCStaticEncodedCacheStats();
  assert(stats.bytes <= ROUTEC_STATIC_ENCODED_CACHE_MAX_BYTES, JSON.stringify(stats));
  assert(stats.entries < 10 && stats.entries >= 6, JSON.stringify(stats));

  // The oldest entry was evicted, so it is compressed again from the new body.
  const replacement = sampleText(1000);
  assert.deepEqual(
    gunzipSync(encodeRouteCStaticBody(replacement, "gzip", { cacheKey: keys[0] })),
    replacement
  );

  clearRouteCStaticEncodedCache();
  encodeRouteCStaticBody(randomBytes(ROUTEC_STATIC_ENCODED_CACHE_MAX_BYTES + 1024), "gzip", {
    cacheKey: "assets/too-large.js",
  });
  assert.deepEqual(getRouteCStaticEncodedCacheStats(), { entries: 0, bytes: 0 });
  clearRouteCStaticEncodedCache();
});

async function reservePort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

function hostEnv(tempHome, port) {
  const env = {
    ...process.env,
    HOME: tempHome,
    OYSTERUN_CONFIG_DIR: join(tempHome, ".oysterun"),
    OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(tempHome, "matrix", "homeserver.sqlite"),
    OYSTERUN_ROUTEC_MATRIX_MEDIA_ROOT: join(tempHome, "matrix", "media"),
    OYSTERUN_PORT: String(port),
    OYSTERUN_REPO_ROOT: repoRoot,
    OYSTERUN_BOUNDARY_TEST: "1",
  };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith("OYSTERUN_") &&
      !["OYSTERUN_CONFIG_DIR", "OYSTERUN_PORT", "OYSTERUN_REPO_ROOT", "OYSTERUN_BOUNDARY_TEST"].includes(key) &&
      !key.startsWith("OYSTERUN_ROUTEC_MATRIX_")
    ) {
      delete env[key];
    }
  }
  return env;
}

async function waitForHealth(baseUrl, child, logPath) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Host exited before health check:\n${readFileSync(logPath, "utf8")}`);
    }
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // The Host is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`Timed out waiting for Host health:\n${readFileSync(logPath, "utf8")}`);
}

async function stopHost(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  child.kill("SIGKILL");
}

// node:http keeps the encoded bytes (fetch would decode them).
function get(baseUrl, path, acceptEncoding) {
  return new Promise((resolveGet, rejectGet) => {
    const request = httpGet(`${baseUrl}${path}`, { headers: { "Accept-Encoding": acceptEncoding } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolveGet({ response, body: Buffer.concat(chunks) }));
      response.on("error", rejectGet);
    });
    request.on("error", rejectGet);
  });
}

function decode(encoding, body) {
  if (encoding === "br") return brotliDecompressSync(body);
  if (encoding === "gzip") return gunzipSync(body);
  return body;
}

test("Host serves web-chat assets with correct encoding headers and byte-identical bodies", async () => {
  assert(existsSync(join(distRoot, "index.html")), "web-chat dist must be built before this test");
  const largestHashedJs = readdirSync(join(distRoot, "assets"))
    .filter((name) => /-[A-Za-z0-9_-]{6,}\.js$/.test(name))
    .map((name) => ({ name, size: statSync(join(distRoot, "assets", name)).size }))
    .sort((a, b) => b.size - a.size)[0].name;
  const hashedProbe = "assets/r1027-ow24-probe-Zq7Xw2Lp.js";
  const plainProbe = "r1027-ow24-probe.js";
  const probeOld = Buffer.from(`console.log("${"a".repeat(4000)}");\n`);
  const probeNew = Buffer.from(`console.log("${"b".repeat(4000)}");\n`);
  // A whole-second mtime survives being restored after the rewrite below.
  const probeTime = new Date("2026-10-29T00:00:00Z");
  for (const probe of [hashedProbe, plainProbe]) {
    writeFileSync(join(distRoot, probe), probeOld);
    utimesSync(join(distRoot, probe), probeTime, probeTime);
  }

  const tempHome = mkdtempSync(join(tmpdir(), "oysterun-r1027-ow24-"));
  const logPath = join(tempHome, "host.log");
  const port = await reservePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logHandle = openSync(logPath, "a");
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: hostServiceDir,
    env: hostEnv(tempHome, port),
    stdio: ["ignore", logHandle, logHandle],
  });
  closeSync(logHandle);
  try {
    await waitForHealth(baseUrl, child, logPath);

    const raw = readFileSync(join(distRoot, "assets", largestHashedJs));
    for (const [acceptEncoding, expected] of [
      ["gzip, deflate, br", "br"],
      ["gzip", "gzip"],
      ["identity", null],
    ]) {
      const { response, body } = await get(baseUrl, `/app/chat-assets/assets/${largestHashedJs}`, acceptEncoding);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers["content-encoding"] ?? null, expected, acceptEncoding);
      assert.equal(response.headers["cache-control"], "public, max-age=31536000, immutable");
      if (expected) assert.match(response.headers.vary || "", /accept-encoding/i);
      assert.deepEqual(decode(expected, body), raw, `${acceptEncoding} body must decode to the file bytes`);
    }
    const again = await get(baseUrl, `/app/chat-assets/assets/${largestHashedJs}`, "br");
    assert.deepEqual(brotliDecompressSync(again.body), raw);

    const staticPage = await get(baseUrl, "/static/favicons/favilcon_lowpoly.svg", "br, gzip");
    assert.equal(staticPage.response.headers["content-encoding"], "br");
    assert.match(staticPage.response.headers.vary || "", /accept-encoding/i);
    assert.deepEqual(
      brotliDecompressSync(staticPage.body),
      readFileSync(join(repoRoot, "static/favicons/favilcon_lowpoly.svg"))
    );

    // Same size and mtime, different bytes: only the content-hashed file is
    // served from the encoded cache; the plain file is compressed per request.
    for (const probe of [hashedProbe, plainProbe]) {
      const first = await get(baseUrl, `/app/chat-assets/${probe}`, "br");
      assert.deepEqual(brotliDecompressSync(first.body), probeOld);
      writeFileSync(join(distRoot, probe), probeNew);
      utimesSync(join(distRoot, probe), probeTime, probeTime);
    }
    const hashedAgain = await get(baseUrl, `/app/chat-assets/${hashedProbe}`, "br");
    assert.equal(hashedAgain.response.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.deepEqual(brotliDecompressSync(hashedAgain.body), probeOld, "hashed asset: cache hit");
    const plainAgain = await get(baseUrl, `/app/chat-assets/${plainProbe}`, "br");
    assert.equal(plainAgain.response.headers["cache-control"], "no-store");
    assert.deepEqual(brotliDecompressSync(plainAgain.body), probeNew, "non-hashed asset: per request");
  } finally {
    await stopHost(child);
    rmSync(tempHome, { recursive: true, force: true });
    rmSync(join(distRoot, hashedProbe), { force: true });
    rmSync(join(distRoot, plainProbe), { force: true });
  }
});
