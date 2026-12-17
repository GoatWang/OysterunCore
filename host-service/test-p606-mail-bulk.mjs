// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MailStore } from "./mail-store.mjs";

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");

function fixture(t, count) {
  const configDir = mkdtempSync(join(tmpdir(), "p606-"));
  const store = new MailStore({ configDir, clock: () => new Date("2026-11-19T01:00:00.000Z") });
  t.after(() => { store.close(); rmSync(configDir, { recursive: true, force: true }); });
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const id = `mail-${index}`;
    store.createMailItem({ id, title: `Mail ${index}`, bodyHtml: "<!doctype html><html><body>x</body></html>", sourceType: "scheduler" });
    ids.push(id);
  }
  return { store, ids };
}

test("bulk read, unread, archive, unarchive and delete update every item in one call", (t) => {
  const { store, ids } = fixture(t, 50);
  assert.equal(store.getUnreadCount(), 50);
  const read = store.bulkTransitionMailItems(ids, "read", { actorType: "dashboard" });
  assert.equal(read.length, 50);
  assert.ok(read.every((result) => result.ok && result.mail.read_at));
  assert.deepEqual(read.map((result) => result.id), ids, "results keep the requested order");
  assert.equal(store.getUnreadCount(), 0);
  store.bulkTransitionMailItems(ids.slice(0, 10), "unread");
  assert.equal(store.getUnreadCount(), 10);
  store.bulkTransitionMailItems(ids.slice(0, 5), "archive");
  assert.equal(store.getUnreadCount(), 5);
  assert.ok(store.getMailItem(ids[0]).archived_at);
  store.bulkTransitionMailItems(ids.slice(0, 5), "unarchive");
  assert.equal(store.getMailItem(ids[0]).archived_at, null);
  const deleted = store.bulkTransitionMailItems(ids, "delete");
  assert.ok(deleted.every((result) => result.ok && result.mail.deleted_at));
  assert.equal(store.getMailItem(ids[0]), null);
  assert.equal(store.getUnreadCount(), 0);
});

test("a missing item fails alone; the others commit", (t) => {
  const { store, ids } = fixture(t, 3);
  const results = store.bulkTransitionMailItems([ids[0], "missing", ids[2]], "archive");
  assert.deepEqual(results.map((result) => [result.id, result.ok]), [[ids[0], true], ["missing", false], [ids[2], true]]);
  assert.match(results[1].error, /not found/i);
  assert.equal(results[1].not_found, true);
  assert.equal(results[0].not_found, undefined);
  assert.ok(store.getMailItem(ids[0]).archived_at);
  assert.ok(store.getMailItem(ids[2]).archived_at);
  assert.equal(store.getMailItem(ids[1]).archived_at, null);
});

test("an unsupported action throws before any change", (t) => {
  const { store, ids } = fixture(t, 1);
  assert.throws(() => store.bulkTransitionMailItems(ids, "purge"), /Unsupported bulk Mail action/);
  assert.equal(store.getUnreadCount(), 1);
});

test("the bulk route keeps the existing Mail scopes and is matched before per-item routes", () => {
  const start = serverSource.indexOf('path === "/mail/items/bulk"');
  assert.ok(start > 0);
  assert.ok(start < serverSource.indexOf("const mailStateMatch = path.match("), "bulk is not treated as a Mail ID");
  const block = serverSource.slice(start, start + 2500);
  assert.match(block, /scope: action === "delete" \? "mail:delete" : "mail:update"/);
  assert.match(block, /unread_count: mailStore\.getUnreadCount\(\)/);
});
