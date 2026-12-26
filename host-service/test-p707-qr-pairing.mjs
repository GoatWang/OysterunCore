// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { buildCompactDirectHostLoginQrPayload } from "./host-login-bootstrap-tokens.mjs";

// P707 slice 1: every login QR (Host Preferences, Setup, show-qr) carries this
// Host's ID, its permanent h- address in `u` (the only field an older App
// reads) and, when active, its custom name in `n`. The App keeps the ID and
// name in the pairing and still connects through the permanent address until
// it verifies the Host on each connection (later P707 slice).

const permanent = "https://h-abcd2345efgh5672.tunnel.oysterun.com";
const custom = "https://demo-host.tunnel.oysterun.com";
const base = { hostId: "host-1", directHostUrl: permanent, bootstrapToken: "boot", expiresAt: "2026-12-03T00:15:00Z" };

test("compact QR keeps the permanent address in u and adds the active custom name as n", () => {
  const withName = buildCompactDirectHostLoginQrPayload({ ...base, customHostUrl: `${custom}/` });
  assert.deepEqual(withName, { t: "odh1", h: "host-1", u: permanent, n: custom, b: "boot", e: 1796256900 });
  assert.equal(buildCompactDirectHostLoginQrPayload(base).n, undefined);
  assert.equal(buildCompactDirectHostLoginQrPayload({ ...base, customHostUrl: permanent }).n, undefined);
  assert.throws(() => buildCompactDirectHostLoginQrPayload({ ...base, customHostUrl: "http://llama.example" }), /must use HTTPS/);
});

function extract(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(name);
}

function extractConst(source, name) {
  const start = source.indexOf(`const ${name} =`);
  assert.ok(start >= 0, name);
  const end = source.indexOf(";", start);
  assert.ok(end > start, name);
  return source.slice(start, end + 1);
}

const page = readFileSync(new URL("../dev/client/web-chat/capacitor-bootstrap/index.html", import.meta.url), "utf8");
const startScreen = {};
vm.runInNewContext(
  [
    ...["OYSTERUN_DOWNLOAD_QR_NOTICE", "NON_OYSTERUN_QR_NOTICE"].map(name => extractConst(page, name)),
    ...["isOysterunDownloadQrUrl", "isManagedSiteUrl", "normalizePairingFields", "parseQrPayload"].map(name => extract(page, name)),
  ].join("\n") +
  "\nexports.OYSTERUN_DOWNLOAD_QR_NOTICE = OYSTERUN_DOWNLOAD_QR_NOTICE;" +
  "\nexports.NON_OYSTERUN_QR_NOTICE = NON_OYSTERUN_QR_NOTICE;" +
  "\nexports.isOysterunDownloadQrUrl = isOysterunDownloadQrUrl;" +
  "\nexports.normalizePairingFields = normalizePairingFields; exports.parseQrPayload = parseQrPayload;",
  { exports: startScreen, URL, normalizeHostOrigin: value => new URL(value).origin },
);

test("the App reads the new QR into a pairing and still connects through the permanent address", () => {
  const qr = JSON.stringify(buildCompactDirectHostLoginQrPayload({ ...base, customHostUrl: custom }));
  const parsed = startScreen.parseQrPayload(qr);
  assert.equal(parsed.origin, permanent);
  assert.equal(parsed.bootstrapToken, "boot");
  assert.deepEqual({ ...parsed.pairing }, { host_id: "host-1", custom_host_url: custom });
  assert.deepEqual({ ...startScreen.normalizePairingFields(parsed.pairing) }, { host_id: "host-1", custom_host_url: custom });
  for (const site of [permanent, custom].map(origin => origin.replace(".tunnel.", "--sites.tunnel."))) {
    assert.throws(() => startScreen.parseQrPayload(JSON.stringify({ u: permanent, b: "x", n: site })), /invalid custom Host address/);
    assert.deepEqual({ ...startScreen.normalizePairingFields({ host_id: "host-1", custom_host_url: site }) }, { host_id: "host-1" });
  }
  // Terminal QR printed by older Hosts ({u,b}) and the verbose payload still work.
  assert.deepEqual({ ...startScreen.parseQrPayload(JSON.stringify({ u: permanent, b: "x" })).pairing }, {});
  assert.equal(startScreen.parseQrPayload(JSON.stringify({ qr_payload: { direct_host_url: permanent, bootstrap_token: "y", host_id: "host-1" } })).pairing.host_id, "host-1");
  assert.throws(() => startScreen.parseQrPayload(JSON.stringify({ u: permanent, b: "x", n: "http://llama.example" })), /invalid custom Host address/);
  assert.deepEqual({ ...startScreen.normalizePairingFields({ host_id: " ", custom_host_url: "http://x" }) }, {});
  // P849 c-24-03: download QR and non-Oysterun / malformed QR use the real App notices.
  assert.throws(
    () => startScreen.parseQrPayload("https://oysterun.com/download"),
    { message: startScreen.OYSTERUN_DOWNLOAD_QR_NOTICE }
  );
  assert.throws(
    () => startScreen.parseQrPayload("https://example.com/not-oysterun"),
    { message: startScreen.NON_OYSTERUN_QR_NOTICE }
  );
  assert.throws(
    () => startScreen.parseQrPayload(JSON.stringify({ qr_payload: "bad", u: permanent, b: "x" })),
    { message: startScreen.NON_OYSTERUN_QR_NOTICE }
  );
});

test("an older App reading the new QR gets only the permanent address", () => {
  // The released start screen's reader: u || direct_host_url || host_url || url.
  const qr = buildCompactDirectHostLoginQrPayload({ ...base, customHostUrl: custom });
  assert.equal(qr.u || qr.direct_host_url || qr.host_url || qr.url, permanent);
});

test("Host Preferences and terminal QRs use the same payload with the permanent address", () => {
  const server = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
  assert.match(server, /persistedEndpoint: tunnelAgent\?\.publicUrl \|\| config\.managed_endpoint,/);
  assert.match(server, /customHostUrl: activeCustom,/);
  const setup = readFileSync(new URL("./setup.mjs", import.meta.url), "utf8");
  assert.match(setup, /function buildTerminalDirectHostLoginQrPayload\(qrPayload\) \{\n  return qrPayload\.compact;\n\}/);
  assert.match(setup, /customHostUrl: await readRunningHostCustomAddress\(config\),/);
  // Every terminal QR (Setup completion and --show-qr) carries the running Host's active custom name.
  const calls = setup.match(/^ +printManagedHostLoginQr\(\{[\s\S]*?\n +\}\);/gm) || [];
  assert.equal(calls.length, 2);
  for (const call of calls) assert.match(call, /customHostUrl: await readRunningHostCustomAddress\(/);
  assert.match(setup, /readRunningHostCustomAddress\(\{\s*port,\s*device_id: data\.device_id,\s*managed_endpoint: allocation\.route\.managed_endpoint,\s*\}\)/);
  // P707 + P797: QR pairing saves under the permanent payload.origin with verified pin and synced custom_host_url.
  assert.match(page, /saveTarget\(payload\.origin, displayName, qrPairing, pin\);/);
});
