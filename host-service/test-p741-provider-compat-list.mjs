// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  createProviderCompatListSource,
  loadProviderCompatList,
  providerCompatPublicKeys,
  verifyProviderCompatList,
} from "./provider-compat-list.mjs";
import { createProviderUpdateChannel } from "./provider-update-channel.mjs";
import { weeklyProviderMail } from "./weekly-provider-mail.mjs";

// P741: the approved provider versions come from a signed Cloud list. A list
// that fails verification is never used or cached; the last verified list stays
// in effect; the Host offers the newest approved version of the same line.

const root = mkdtempSync(join(tmpdir(), "p741-host-"));
test.after(() => rmSync(root, { recursive: true, force: true }));
const team = generateKeyPairSync("ed25519");
const attacker = generateKeyPairSync("ed25519");
const publicKeys = { "provider-compat-v1": team.publicKey.export({ type: "spki", format: "pem" }) };
let file = 0;
const cacheFile = () => join(root, `cache-${++file}.json`);

function envelope(list, { key = team.privateKey, keyId = "provider-compat-v1" } = {}) {
  const payload = Buffer.from(JSON.stringify({ schema: 1, stage: "prod", issued_at: "2026-12-06T12:30:00Z", ...list }));
  return { key_id: keyId, payload: payload.toString("base64url"), signature: sign(null, payload, key).toString("base64url") };
}
const served = (value) => async () => value instanceof Error ? Promise.reject(value) : Response.json(value);
const load = (cache, fetchList) => loadProviderCompatList({ url: "http://cloud.invalid/api/provider-compat", stage: "prod", cacheFile: cache, fetchList, publicKeys });

test("P741 the package ships only the production Ed25519 public key", () => {
  assert.deepEqual(Object.keys(providerCompatPublicKeys), ["provider-compat-v1"]);
  assert.ok(Object.isFrozen(providerCompatPublicKeys));
  const key = createPublicKey(providerCompatPublicKeys["provider-compat-v1"]);
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert.equal(key.type, "public");
});

test("P741 a valid list is verified and cached; tampered, foreign-key, unknown-key and other-stage lists are refused", async () => {
  const good = envelope({ revision: 1, providers: { codex: ["0.172.0"] } });
  assert.deepEqual(verifyProviderCompatList(good, { publicKeys, stage: "prod" }).providers, { codex: ["0.172.0"] });
  const changed = JSON.parse(Buffer.from(good.payload, "base64url"));
  changed.providers.codex.push("0.199.0");
  const cases = {
    modified_payload: { ...good, payload: Buffer.from(JSON.stringify(changed)).toString("base64url") },
    other_signing_key: envelope({ revision: 1, providers: { codex: ["0.199.0"] } }, { key: attacker.privateKey }),
    unknown_key_id: envelope({ revision: 1, providers: {} }, { keyId: "provider-compat-v9" }),
    prototype_key_id: { ...good, key_id: "toString" },
    not_stable_version: envelope({ revision: 1, providers: { codex: ["0.199.0-alpha.1"] } }),
  };
  for (const [name, bad] of Object.entries(cases)) {
    const cache = cacheFile();
    const result = await load(cache, served(bad));
    assert.deepEqual([result.source, result.list], ["none", null], name);
    assert.equal(existsSync(cache), false, `${name} is never cached`);
  }
  assert.throws(() => verifyProviderCompatList(good, { publicKeys, stage: "beta" }), /Unexpected list content/);
  const cache = cacheFile();
  const fresh = await load(cache, served(good));
  assert.equal(fresh.source, "cloud");
  assert.deepEqual(JSON.parse(readFileSync(cache, "utf8")), good);
});

test("P741 outage, tampering and a replayed older list keep the last verified list", async () => {
  const cache = cacheFile();
  const second = envelope({ revision: 2, providers: { codex: ["0.172.0", "0.173.0"] } });
  await load(cache, served(second));
  const outage = await load(cache, served(Error("connect ECONNREFUSED")));
  assert.deepEqual([outage.source, outage.list.revision], ["cache", 2]);
  const replay = await load(cache, served(envelope({ revision: 1, providers: { codex: ["0.172.0"] } })));
  assert.deepEqual([replay.source, replay.list.revision], ["cache", 2]);
  assert.match(replay.error, /Older list/);
  assert.deepEqual(JSON.parse(readFileSync(cache, "utf8")), second);
  const notFound = await load(cache, async () => new Response("{}", { status: 404 }));
  assert.equal(notFound.source, "cache");
  // A cache file changed on disk fails verification like a Cloud answer.
  const corrupted = JSON.parse(readFileSync(cache, "utf8"));
  corrupted.signature = corrupted.signature.replace(/^./, (c) => c === "A" ? "B" : "A");
  writeFileSync(cache, JSON.stringify(corrupted));
  const none = await load(cache, served(Error("offline")));
  assert.deepEqual([none.source, none.list], ["none", null]);
});

test("P741 one Cloud read serves every provider row of a weekly check", async () => {
  let reads = 0;
  let clock = 0;
  const source = createProviderCompatListSource({
    location: () => ({ url: "http://cloud.invalid/api/provider-compat", stage: "prod" }),
    cacheFile: cacheFile(), publicKeys, now: () => clock,
    fetchList: async () => { reads += 1; return Response.json(envelope({ revision: 3, providers: {} })); },
  });
  await Promise.all([source(), source(), source()]);
  assert.equal(reads, 1);
  clock += 6 * 60000;
  await source();
  assert.equal(reads, 2);
});

test("P741 the Host offers the newest approved version of the same line, never above the official latest", async () => {
  const dir = mkdtempSync(join(root, "codex-"));
  const command = join(dir, "codex");
  writeFileSync(command, "#!/bin/sh\necho 'codex-cli 0.170.0'\n", { mode: 0o755 });
  const versions = Object.fromEntries(["0.170.0", "0.171.0", "0.175.0", "0.180.0"].map((v) => [v, {}]));
  let approved;
  const channel = createProviderUpdateChannel({
    env: { ...process.env, PATH: dir }, config: () => ({ codex_command: command }), fallbackDirectories: [],
    fetchSource: async () => ({ json: async () => ({ versions }) }), approvedList: async () => approved,
  });
  approved = { list: { providers: { codex: ["0.171.0", "0.175.0", "0.181.0", "1.0.0", "0.169.0"] } } };
  const row = await channel.inspect("codex");
  // The fixture registry has no tarballs, so the row stays report-only, but the offered version is decided.
  assert.deepEqual([row.installed, row.latest, row.official_latest], ["0.170.0", "0.175.0", "0.180.0"]);
  approved = { list: { providers: { codex: ["0.169.0", "1.0.0"] } } };
  assert.deepEqual(await channel.inspect("codex").then((r) => [r.status, r.reason, r.latest]),
    ["unapproved", "Awaiting compatibility review", "0.180.0"]);
  approved = { list: null };
  assert.deepEqual(await channel.inspect("codex").then((r) => [r.status, r.reason]),
    ["unapproved", "Compatibility list unavailable"]);
});

test("P741 weekly Mail: actionable rows in the table, waiting versions in one line, all current in one sentence", () => {
  const mail = weeklyProviderMail({ week: "2026-12-07", rows: [
    { id: "codex", name: "Codex", status: "updated", installed: "0.171.0", latest: "0.172.0" },
    { id: "claude", name: "Claude Code", status: "unapproved", reason: "Awaiting compatibility review", installed: "2.1.296", latest: "2.1.336" },
    { id: "xai", name: "Grok", status: "unapproved", reason: "Awaiting compatibility review", installed: "1.0.70", latest: "1.0.103" },
    { id: "opencode", name: "OpenCode", status: "current", installed: "1.19.6" },
    { id: "agy", name: "Antigravity CLI", status: "not_installed", reason: "not_found" },
  ] });
  assert.match(mail.bodyHtml, /<td>Codex<\/td><td>0.171.0<\/td><td>0.172.0<\/td><td>Updated<\/td>/);
  assert.match(mail.bodyHtml, /<p>Newer versions awaiting approval: Claude Code 2.1.336, Grok 1.0.103<\/p>/);
  for (const hidden of ["OpenCode", "Antigravity", "<td>Claude Code"]) assert.doesNotMatch(mail.bodyHtml, new RegExp(hidden));
  assert.equal(mail.severity, "info");

  const current = weeklyProviderMail({ week: "2026-12-07", rows: [
    { id: "codex", name: "Codex", status: "current", installed: "0.172.0" },
    { id: "agy", name: "Antigravity CLI", status: "disabled" },
  ] });
  assert.equal(current.title, "Weekly provider check: all up to date");
  assert.equal(current.bodyHtml, "<p>Week of 2026-12-07</p><p>All providers are up to date.</p>");

  const unavailable = weeklyProviderMail({ week: "2026-12-07", rows: [
    { id: "codex", name: "Codex", status: "unapproved", reason: "Compatibility list unavailable", installed: "0.171.0", latest: "0.173.0" },
    { id: "xai", name: "Grok", status: "check_failed", reason: "Official version lookup failed" },
  ] });
  assert.match(unavailable.bodyHtml, /<p>Compatibility list unavailable; no update was offered for: Codex 0.173.0<\/p>/);
  assert.match(unavailable.bodyHtml, /<td>Grok<\/td><td>—<\/td><td>—<\/td><td>Check failed · Official version lookup failed<\/td>/);
  assert.equal(unavailable.severity, "warning");
  assert.equal(unavailable.title, "Weekly provider check: 1 compatibility list unavailable, 1 check failed");
});
