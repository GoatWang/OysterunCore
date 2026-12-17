import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { claimRelayQuotaNotices } from "./connectivity/relay-quota-notice.mjs";

mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const path = join(process.env.OYSTERUN_CONFIG_DIR, "quota-notice-test.sqlite");
const dec = new Date("2026-12-31T23:59:59Z");
const jan = new Date("2027-01-01T00:00:00Z");
const resets_at = jan.toISOString();

// A Cloud before P746: one limit, which is the Oysterun limit (P697 behavior).
const quota = { host_id: "A", period_start: "2026-12-01", monthly_limit_bytes: 100, relay_egress_bytes: 79, state: "normal" };
let db = new Database(path);
assert.deepEqual(claimRelayQuotaNotices(db, quota, dec), []);
Object.assign(quota, { state: "warning", relay_egress_bytes: 80 });
assert.deepEqual(claimRelayQuotaNotices(db, quota, dec), [{ bucket: "oysterun", counted_bytes: 80, limit_bytes: 100, resets_at }]);
db.close();
db = new Database(path);
assert.deepEqual(claimRelayQuotaNotices(db, quota, dec), []);
assert.deepEqual(claimRelayQuotaNotices(db, { ...quota, state: "relay_suspended", relay_egress_bytes: 100 }, dec), []);
assert.equal(claimRelayQuotaNotices(db, { ...quota, host_id: "B" }, dec).length, 1);
assert.deepEqual(claimRelayQuotaNotices(db, quota, jan), []);
assert.equal(claimRelayQuotaNotices(db, { ...quota, period_start: "2027-01-01" }, jan).length, 1);
db.close();

// P746: two limits, two notices, each claimed once a month, Oysterun first.
db = new Database(join(process.env.OYSTERUN_CONFIG_DIR, "quota-notice-p746.sqlite"));
const bucket = (counted, state) => ({ counted_bytes: counted, limit_bytes: 100, percent_used: counted, state });
const both = {
  host_id: "C", period_start: "2026-12-01", state: "warning",
  oysterun: bucket(85, "warning"), site: bucket(90, "warning"),
};
assert.deepEqual(claimRelayQuotaNotices(db, both, dec), [
  { bucket: "oysterun", counted_bytes: 85, limit_bytes: 100, resets_at },
  { bucket: "site", counted_bytes: 90, limit_bytes: 100, resets_at },
]);
assert.deepEqual(claimRelayQuotaNotices(db, { ...both, site: bucket(100, "site_suspended") }, dec), []);
const siteOnly = { host_id: "D", period_start: "2026-12-01", state: "normal", oysterun: bucket(10, "normal"), site: bucket(80, "warning") };
assert.deepEqual(claimRelayQuotaNotices(db, siteOnly, dec).map((n) => n.bucket), ["site"]);
assert.deepEqual(
  claimRelayQuotaNotices(db, { ...siteOnly, state: "warning", oysterun: bucket(80, "warning") }, dec).map((n) => n.bucket),
  ["oysterun"],
  "the other limit's notice comes once on its own",
);
// The switch month (Owner Q-B1 B): a notice already given by the single-limit Host is the Oysterun notice.
db.exec("CREATE TABLE IF NOT EXISTS relay_quota_notice (host_id TEXT NOT NULL, period_start TEXT NOT NULL, PRIMARY KEY (host_id, period_start))");
db.prepare("INSERT INTO relay_quota_notice VALUES ('E', '2026-12-01')").run();
assert.deepEqual(
  claimRelayQuotaNotices(db, { ...both, host_id: "E" }, dec).map((n) => n.bucket),
  ["site"],
);
db.close();
