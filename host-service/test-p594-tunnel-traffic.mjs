// P594: GET /usage/tunnel-traffic shapes this Host's daily tunnel usage from Cloud
// (contract round20261117/p594/HOST_API_CONTRACT.md). A fake Cloud client; no network.
import assert from "node:assert/strict";
import test from "node:test";

import { readTunnelTraffic, TUNNEL_TRAFFIC_DAYS } from "./connectivity/tunnel-traffic.mjs";

const NOW = Date.UTC(2026, 10, 17, 9, 30); // 2026-11-17T09:30Z
const QUOTA = {
  host_id: "host-1", managed_hostname: "h-a.tunnel.oysterun.com", period_start: "2026-11-01",
  relay_egress_bytes: 3_972_844_748, monthly_limit_bytes: 10_737_418_240,
  warning_threshold_bytes: 8_589_934_592, percent_used: 37.0, state: "normal",
};

function cloudError(status, code) {
  return Object.assign(new Error(code), { status, code });
}

function fakeCloud(answers) {
  const calls = [];
  const cloudJson = async (path, options) => {
    calls.push([options?.method, path]);
    const answer = answers(path);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, cloudJson };
}

test("30 UTC days with the month card, Relay days hatched outside daily data and reporting", async () => {
  const { calls, cloudJson } = fakeCloud(() => ({
    host_id: "host-1", from_date: "2026-10-19", to_date: "2026-11-17",
    daily_available_from: "2026-11-10",
    reported_through: "2026-11-16T23:58:00Z",
    days: [
      { usage_date: "2026-10-30", bootstrap_egress_bytes: 9, turn_ingress_bytes: 9, turn_egress_bytes: 9, direct_ingress_bytes: 9, direct_egress_bytes: 9 },
      { usage_date: "2026-11-12", bootstrap_egress_bytes: 100, turn_ingress_bytes: 7, turn_egress_bytes: 40, direct_ingress_bytes: 5, direct_egress_bytes: 6 },
      { usage_date: "2026-11-17", bootstrap_egress_bytes: 1, turn_ingress_bytes: 0, turn_egress_bytes: 2, direct_ingress_bytes: 3, direct_egress_bytes: 4 },
    ],
    quota: QUOTA,
    month_direct_bytes: 7_194_070_528,
  }));
  const body = await readTunnelTraffic({ managed: true, cloudJson, nowMs: NOW });
  assert.deepEqual(calls, [["GET", "/api/connectivity/host/usage/daily?from=2026-10-19&to=2026-11-17"]]);
  assert.equal(body.status, "ok");
  assert.equal(body.timezone, "UTC");
  assert.deepEqual(body.range, { from: "2026-10-19", to: "2026-11-17" });
  assert.deepEqual(body.month, {
    period_start: "2026-11-01", counted_bytes: 3_972_844_748, limit_bytes: 10_737_418_240,
    percent: 37.0, state: "normal", resets_at: "2026-12-01T00:00:00Z", direct_bytes: 7_194_070_528,
    host_id: "host-1", managed_hostname: "h-a.tunnel.oysterun.com",
    // P746: a Cloud before P746 has one limit, the Oysterun limit, and no site limit.
    oysterun: { counted_bytes: 3_972_844_748, limit_bytes: 10_737_418_240, percent: 37.0, state: "normal" },
    site: null,
  });
  assert.equal(body.days.length, TUNNEL_TRAFFIC_DAYS);
  assert.equal(body.days[0].date, "2026-10-19");
  assert.equal(body.days.at(-1).date, "2026-11-17");
  const day = (date) => body.days.find((entry) => entry.date === date);
  // Before daily data: nothing is guessed (even a stray row is not shown).
  assert.deepEqual(day("2026-10-30"), {
    date: "2026-10-30", in_current_month: false, relay_reported: false,
    bootstrap_bytes: null, turn_bytes: null, counted_bytes: null, direct_bytes: null,
    site_bytes: null, oysterun_bytes: null,
  });
  assert.deepEqual(day("2026-11-12"), {
    date: "2026-11-12", in_current_month: true, relay_reported: true,
    bootstrap_bytes: 100, turn_bytes: 40, counted_bytes: 140, direct_bytes: 11,
    site_bytes: 0, oysterun_bytes: 140,
  });
  // A reported day without traffic is a real 0.
  assert.deepEqual(day("2026-11-13"), {
    date: "2026-11-13", in_current_month: true, relay_reported: true,
    bootstrap_bytes: 0, turn_bytes: 0, counted_bytes: 0, direct_bytes: 0,
    site_bytes: 0, oysterun_bytes: 0,
  });
  // After what the Relay has reported: Relay part hatched, Direct still shown.
  assert.deepEqual(day("2026-11-17"), {
    date: "2026-11-17", in_current_month: true, relay_reported: false,
    bootstrap_bytes: null, turn_bytes: null, counted_bytes: null, direct_bytes: 7,
    site_bytes: null, oysterun_bytes: null,
  });
});

test("P746: two limits; each day splits relayed bytes into site and Oysterun traffic", async () => {
  const bucket = (counted, state) => ({ counted_bytes: counted, limit_bytes: 10_737_418_240, percent_used: 80.5, state });
  const { cloudJson } = fakeCloud(() => ({
    daily_available_from: "2026-11-01", reported_through: "2026-11-17T09:00:00Z",
    days: [{ usage_date: "2026-11-12", bootstrap_egress_bytes: 100, site_egress_bytes: 70, turn_ingress_bytes: 0,
      turn_egress_bytes: 40, direct_ingress_bytes: 0, direct_egress_bytes: 0 }],
    quota: { ...QUOTA, state: "normal", oysterun: bucket(3_000, "normal"), site: bucket(8_643_000_000, "site_suspended") },
    month_direct_bytes: 0,
  }));
  const body = await readTunnelTraffic({ managed: true, cloudJson, nowMs: NOW });
  assert.deepEqual(body.month.site, { counted_bytes: 8_643_000_000, limit_bytes: 10_737_418_240, percent: 80.5, state: "exhausted" });
  assert.equal(body.month.oysterun.state, "normal");
  const day = body.days.find((entry) => entry.date === "2026-11-12");
  assert.equal(day.site_bytes, 70);
  assert.equal(day.oysterun_bytes, 70, "web bytes that are not site traffic, plus TURN");
  assert.equal(day.counted_bytes, 140, "all relayed bytes, as before");
});

test("a Cloud without the daily endpoint: daily_unsupported with the month from /host/quota", async () => {
  const { calls, cloudJson } = fakeCloud((path) => (path.startsWith("/api/connectivity/host/usage/daily")
    ? cloudError(404, "Not Found") : QUOTA));
  const body = await readTunnelTraffic({ managed: true, cloudJson, nowMs: NOW });
  assert.equal(body.status, "daily_unsupported");
  assert.equal(body.month.counted_bytes, 3_972_844_748);
  assert.equal(body.month.direct_bytes, null);
  assert.equal(body.days, undefined);
  assert.deepEqual(calls.at(-1), ["GET", "/api/connectivity/host/quota"]);
});

test("no Managed address: not_managed, without asking Cloud", async () => {
  const { calls, cloudJson } = fakeCloud(() => { throw new Error("must not be called"); });
  assert.deepEqual(await readTunnelTraffic({ managed: false, cloudJson, nowMs: NOW }), { status: "not_managed" });
  assert.deepEqual(calls, []);
  const routeless = fakeCloud(() => cloudError(404, "connectivity_route_not_found"));
  assert.deepEqual(await readTunnelTraffic({ managed: true, cloudJson: routeless.cloudJson, nowMs: NOW }), { status: "not_managed" });
});

test("any other Cloud failure is left to the route (503 cloud_unreachable)", async () => {
  for (const failure of [cloudError(503, "upstream"), cloudError(401, "unauthorized"), new TypeError("fetch failed")]) {
    const { cloudJson } = fakeCloud(() => failure);
    await assert.rejects(readTunnelTraffic({ managed: true, cloudJson, nowMs: NOW }), (error) => error === failure);
  }
});
