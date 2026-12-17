// P787 (Owner 2026-12-08 A + 2026-12-12 Q3=A):
// - mailto:jeremy@oysterun.com prefill with permanent h- URL, traffic type, usage/limit, and zero secrets;
// - 80% notice still claimed at most once per traffic type per month even after raising the limit (Q3=A);
// - Usage / usage tunnel reflects per-Host effective limit and carries managed_hostname/host_id;
// - P781 429 response carries X-Oysterun-Relay-Host into getOysterunTrafficLimitHostUrl().

import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import Database from "better-sqlite3";
import { claimRelayQuotaNotices } from "./connectivity/relay-quota-notice.mjs";
import { readTunnelTraffic } from "./connectivity/tunnel-traffic.mjs";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(hostServiceDir, "..");
const webChatRequire = createRequire(join(repoRoot, "dev/client/web-chat/package.json"));
const ts = webChatRequire("typescript");

function loadTsModule(relPath, extraStubs = {}) {
  const fullPath = join(repoRoot, relPath);
  const source = readFileSync(fullPath, "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  const dir = dirname(relPath);
  vm.runInNewContext(outputText, {
    module: mod,
    exports: mod.exports,
    require(id) {
      if (id in extraStubs) return extraStubs[id];
      if (id.startsWith("./")) {
        return loadTsModule(join(dir, `${id.slice(2)}.ts`), extraStubs);
      }
      throw new Error(`Unexpected require: ${id}`);
    },
    URL,
    CustomEvent,
    window: extraStubs.__window,
  });
  return mod.exports;
}

const increaseMod = loadTsModule("dev/client/web-chat/src/oysterun/trafficLimitIncrease.ts");
const { buildTrafficLimitIncreaseMailto, normalizeManagedHostUrl, TRAFFIC_LIMIT_INCREASE_EMAIL } = increaseMod;

assert.equal(TRAFFIC_LIMIT_INCREASE_EMAIL, "jeremy@oysterun.com");

// 1. mailto: prefill includes permanent h- URL, traffic type, usage & limit, and never leaks secrets/tokens.
const mailtoOysterun = buildTrafficLimitIncreaseMailto({
  bucket: "oysterun",
  hostUrl: "https://h-abcd2345efgh5672.tunnel.oysterun.com/app/?token=secret-jwt-123#frag",
  countedBytes: 8.5 * 1024 ** 3,
  limitBytes: 10 * 1024 ** 3,
});
assert.ok(mailtoOysterun.startsWith("mailto:jeremy@oysterun.com?"));
const decodedOysterun = decodeURIComponent(mailtoOysterun);
assert.match(decodedOysterun, /subject=Request traffic limit increase \(Oysterun traffic\)/);
assert.match(decodedOysterun, /Host: https:\/\/h-abcd2345efgh5672\.tunnel\.oysterun\.com/);
assert.match(decodedOysterun, /Traffic: Oysterun traffic/);
assert.match(decodedOysterun, /This month: 8\.5 GB of 10\.0 GB/);
assert.doesNotMatch(decodedOysterun, /secret-jwt-123|token=|frag/i);

// 2. --sites URL is normalized to permanent h- URL, and hostId fallback works when no URL is available.
assert.equal(
  normalizeManagedHostUrl("https://h-abcd2345efgh5672--sites.tunnel.oysterun.com/sites/demo/?pw=abc"),
  "https://h-abcd2345efgh5672.tunnel.oysterun.com"
);
const mailtoSiteFallback = buildTrafficLimitIncreaseMailto({
  bucket: "site",
  hostId: "c38ad05e-28d0-4baa-a171-86b555055403",
  countedBytes: 9 * 1024 ** 3,
  limitBytes: 10 * 1024 ** 3,
});
const decodedSite = decodeURIComponent(mailtoSiteFallback);
assert.match(decodedSite, /Host ID: c38ad05e-28d0-4baa-a171-86b555055403/);
assert.match(decodedSite, /Traffic: Site traffic/);
assert.match(decodedSite, /This month: 9\.0 GB of 10\.0 GB/);

// 3. Q3=A: raising per-Host limit does NOT reset the once-a-month 80% notice per traffic type.
mkdirSync(process.env.OYSTERUN_CONFIG_DIR, { recursive: true });
const db = new Database(join(process.env.OYSTERUN_CONFIG_DIR, "p787-q3a.sqlite"));
const dec = new Date("2026-12-12T12:00:00Z");
const quotaAt80 = {
  host_id: "host-p787",
  managed_hostname: "h-abcd2345efgh5672.tunnel.oysterun.com",
  period_start: "2026-12-01",
  state: "warning",
  oysterun: { counted_bytes: 800, limit_bytes: 1000, percent_used: 80, state: "warning" },
  site: { counted_bytes: 100, limit_bytes: 1000, percent_used: 10, state: "normal" },
};
const firstClaim = claimRelayQuotaNotices(db, quotaAt80, dec);
assert.equal(firstClaim.length, 1);
assert.equal(firstClaim[0].bucket, "oysterun");
assert.equal(firstClaim[0].managed_hostname, "h-abcd2345efgh5672.tunnel.oysterun.com");

// Now raise the limit to 5000 and push usage to 4200 (84% of the new limit) in the SAME month.
const quotaAfterRaise = {
  ...quotaAt80,
  oysterun: { counted_bytes: 4200, limit_bytes: 5000, percent_used: 84, state: "warning" },
};
assert.deepEqual(
  claimRelayQuotaNotices(db, quotaAfterRaise, dec),
  [],
  "Q3=A: raising the limit must NOT trigger a second 80% notice for the same traffic type in the same month"
);
db.close();

// 4. readTunnelTraffic (Usage page + `usage tunnel` CLI) reflects the per-Host effective limit and managed_hostname.
const traffic = await readTunnelTraffic({
  managed: true,
  nowMs: Date.parse("2026-12-12T12:00:00Z"),
  cloudJson: async () => ({
    reported_through: "2026-12-12T11:00:00Z",
    daily_available_from: "2026-12-01",
    month_direct_bytes: 0,
    days: [],
    quota: {
      host_id: "host-p787",
      managed_hostname: "h-abcd2345efgh5672.tunnel.oysterun.com",
      period_start: "2026-12-01",
      relay_egress_bytes: 12 * 1024 ** 3,
      monthly_limit_bytes: 50 * 1024 ** 3,
      percent_used: 24,
      state: "normal",
      oysterun: { counted_bytes: 12 * 1024 ** 3, limit_bytes: 50 * 1024 ** 3, percent_used: 24, state: "normal" },
      site: { counted_bytes: 2 * 1024 ** 3, limit_bytes: 25 * 1024 ** 3, percent_used: 8, state: "normal" },
    },
  }),
});
assert.equal(traffic.status, "ok");
assert.equal(traffic.month.oysterun.limit_bytes, 50 * 1024 ** 3);
assert.equal(traffic.month.site.limit_bytes, 25 * 1024 ** 3);
assert.equal(traffic.month.managed_hostname, "h-abcd2345efgh5672.tunnel.oysterun.com");
assert.equal(traffic.month.host_id, "host-p787");

// 5. P781/P787: throwIfOysterunTrafficLimit captures X-Oysterun-Relay-Host into event detail and getter.
const events = [];
const limitMod = loadTsModule("dev/client/web-chat/src/oysterun/oysterunTrafficLimit.ts", {
  __window: { dispatchEvent: (ev) => events.push(ev) },
});
const fakeHeaders = new Map([
  ["x-oysterun-relay-limit", "oysterun"],
  ["x-oysterun-relay-host", "h-abcd2345efgh5672.tunnel.oysterun.com"],
]);
assert.throws(
  () => limitMod.throwIfOysterunTrafficLimit(
    { status: 429, headers: { get: (k) => fakeHeaders.get(k.toLowerCase()) || null } },
    "/sessions"
  ),
  (err) => err.status === 429 && err.hostUrl === "https://h-abcd2345efgh5672.tunnel.oysterun.com"
);
assert.equal(limitMod.getOysterunTrafficLimitHostUrl(), "https://h-abcd2345efgh5672.tunnel.oysterun.com");
assert.equal(events.length, 1);
assert.equal(events[0].detail.hostUrl, "https://h-abcd2345efgh5672.tunnel.oysterun.com");

console.log("test-p787-traffic-limit-increase: PASS");
