// P675 (Owner Q1 A): a website sign-in lasts 30 days, survives a Host restart
// (the store is read back from its private file), and ends when the password or
// access mode changes, at logout, or after 30 days. Only hashes are written.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WEBSITE_SESSION_MAX_AGE_SECONDS,
  WEBSITE_SESSION_STORE_FILE,
  WEBSITE_SESSION_TTL_MS,
  WebsiteSessionStore,
} from "./website-session-store.mjs";

const dir = mkdtempSync(join(tmpdir(), "oysterun-p675-"));
let clock = Date.UTC(2026, 10, 29);
const now = () => clock;
const pw = { access: "password", password: "secret-1" };
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

try {
  check("30 days", () => {
    assert.equal(WEBSITE_SESSION_MAX_AGE_SECONDS, 2592000);
    assert.equal(WEBSITE_SESSION_TTL_MS, 2592000 * 1000);
  });

  let token;
  check("a sign-in works for its website only", () => {
    const store = new WebsiteSessionStore({ configDir: dir, now });
    token = store.create("site-a", pw);
    assert.equal(store.verify(token, "site-a", pw), true);
    assert.equal(store.verify(token, "site-b", pw), false);
    assert.equal(store.verify("other-token", "site-a", pw), false);
  });

  check("the file holds hashes only, privately", () => {
    const path = join(dir, WEBSITE_SESSION_STORE_FILE);
    const text = readFileSync(path, "utf8");
    assert.ok(!text.includes(token), "no token text");
    assert.ok(!text.includes("secret-1"), "no password text");
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const row = JSON.parse(text).sessions[0];
    assert.equal(row.agent_id, "site-a");
    assert.equal(row.expires_at_ms - row.issued_at_ms, WEBSITE_SESSION_TTL_MS);
  });

  check("a Host restart (a new store on the same folder) keeps the sign-in", () => {
    clock += 3 * 24 * 60 * 60 * 1000;
    const restarted = new WebsiteSessionStore({ configDir: dir, now });
    assert.equal(restarted.verify(token, "site-a", pw), true);
  });

  check("after 30 days the sign-in ends and is removed", () => {
    const store = new WebsiteSessionStore({ configDir: dir, now });
    clock += WEBSITE_SESSION_TTL_MS;
    assert.equal(store.verify(token, "site-a", pw), false);
    clock -= WEBSITE_SESSION_TTL_MS;
    assert.equal(store.verify(token, "site-a", pw), false, "removed, not only refused");
  });

  check("expired sign-ins are dropped when the Host reads the file back", () => {
    const store = new WebsiteSessionStore({ configDir: dir, now });
    store.create("site-a", pw);
    clock += WEBSITE_SESSION_TTL_MS + 1;
    new WebsiteSessionStore({ configDir: dir, now });
    assert.throws(() => statSync(join(dir, WEBSITE_SESSION_STORE_FILE)), /ENOENT/, "no live sign-in left");
  });

  check("a changed password ends every sign-in made under the old one", () => {
    const store = new WebsiteSessionStore({ configDir: dir, now });
    const t = store.create("site-a", pw);
    assert.equal(store.verify(t, "site-a", { access: "password", password: "secret-2" }), false);
    assert.equal(store.verify(t, "site-a", pw), false, "changing it back does not revive it");
  });

  check("a changed access mode ends the sign-in", () => {
    const store = new WebsiteSessionStore({ configDir: dir, now });
    const t = store.create("site-a", { access: "owner_only" });
    assert.equal(store.verify(t, "site-a", { access: "owner_only" }), true, "App handoff to an owner_only website");
    assert.equal(store.verify(t, "site-a", pw), false);
    const p = store.create("site-a", pw);
    assert.equal(store.verify(p, "site-a", { access: "public" }), false);
  });

  check("logout removes the sign-in, also after a restart", () => {
    const store = new WebsiteSessionStore({ configDir: dir, now });
    const t = store.create("site-a", pw);
    assert.equal(store.delete(t), true);
    assert.equal(new WebsiteSessionStore({ configDir: dir, now }).verify(t, "site-a", pw), false);
  });

  check("a file other users can read is refused", () => {
    const path = join(dir, WEBSITE_SESSION_STORE_FILE);
    writeFileSync(path, JSON.stringify({ sessions: [] }));
    chmodSync(path, 0o644);
    assert.throws(() => new WebsiteSessionStore({ configDir: dir, now }), /private regular file/);
  });

  console.log(`# pass ${passed}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
