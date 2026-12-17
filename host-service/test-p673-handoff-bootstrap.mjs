// P673 (Owner 2026-11-24): opening a website from the App or web chat no longer depends on the WebRTC data channel.
// The handoff request goes over ordinary HTTPS (the Bootstrap path the website itself uses) even while WebRTC is
// the active path, with a 10 s limit and a clear error; the page check afterwards revalidates (no-cache) instead of
// downloading the page again. Harness of test-p308-dispatched-transport-decoding.mjs.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const origin = "https://h-p673abcdefghijkl.tunnel.oysterun.com";
const noop = () => {};
globalThis.window = { location: { href: `${origin}/app/web`, origin }, fetch: async () => Response.json({}) };
globalThis.document = { visibilityState: "visible", addEventListener: noop, removeEventListener: noop };
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: { onLine: true, connection: { addEventListener: noop, removeEventListener: noop } },
});
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = store();
globalThis.sessionStorage = store();
globalThis.RTCPeerConnection = function RTCPeerConnection() {};

const { ManagedHostBrowserConnection } = await import("../dev/client/connectivity/managed-host-browser.mjs");

function client() {
  const bootstrapCalls = [];
  const connection = new ManagedHostBrowserConnection({
    origin,
    fetchImpl: async (url, init) => {
      bootstrapCalls.push({ path: new URL(url, origin).pathname, method: init?.method, signal: init?.signal || null });
      return Response.json({ launch_url: "/browser-handoff/fixture" });
    },
  });
  connection.start = async () => {};
  const webrtcCalls = [];
  const webrtc = { async request(request) { webrtcCalls.push(request.path); return new Promise(() => {}); } };
  return { connection, webrtc, bootstrapCalls, webrtcCalls };
}

test("P673 a bootstrapOnly request goes over HTTPS while WebRTC is the active path", async () => {
  const c = client();
  await c.connection.logicalConnection.activateWebRtc({ transport: c.webrtc, connectionId: "rtc-1" });
  assert.equal(c.connection.logicalConnection.status().active_path_kind, "webrtc");
  const dispatched = [];
  const controller = new AbortController();
  const response = await c.connection.fetch("/api/browser/handoff", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: controller.signal,
  }, { bootstrapOnly: true, onDispatch: (kind) => dispatched.push(kind) });
  assert.equal(response.status, 200);
  assert.deepEqual(c.bootstrapCalls.map((call) => call.path), ["/api/browser/handoff"]);
  assert.equal(c.bootstrapCalls[0].signal, controller.signal, "the caller's limit applies to the HTTPS request");
  assert.deepEqual(c.webrtcCalls, [], "the data channel is not used");
  assert.deepEqual(dispatched, ["bootstrap"]);
  // Without the option the same request still uses the active WebRTC path (other requests unchanged).
  void c.connection.fetch("/api/other", { method: "POST", body: "{}" }).catch(() => undefined);
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(c.webrtcCalls, ["/api/other"]);
});

test("P673 the web client sends the handoff bootstrapOnly with a 10 s limit; P744 the Host checks the page", () => {
  const client = readFileSync(new URL("../dev/client/web-chat/src/oysterun/OysterunHostClient.ts", import.meta.url), "utf8");
  assert.match(client, /export const OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS = 10_000;/);
  const handoff = client.slice(client.indexOf("export async function createOysterunHostBrowserHandoffLaunch("),
    client.indexOf("export function getOysterunHostSessionBrowserPathOrTargetFallback("));
  assert.match(handoff, /window\.setTimeout\(\(\) => controller\.abort\(\), OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS\)/);
  assert.match(handoff, /signal: controller\.signal,[\s\S]*\{ bootstrapOnly: true \}/);
  assert.match(handoff, /Oysterun didn't answer within \$\{OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS \/ 1000\} seconds/);
  const validate = client.slice(client.indexOf("export async function validateOysterunHostBrowserTarget("),
    client.indexOf("export const OYSTERUN_BROWSER_HANDOFF_TIMEOUT_MS"));
  // P744: the website is on its own address; the Host checks the page (no page download from this origin).
  assert.match(validate, /hostJson<[^>]+>\('\/api\/browser\/site-status'/);
  assert.doesNotMatch(validate, /fetch\(normalizedTarget/);
});
