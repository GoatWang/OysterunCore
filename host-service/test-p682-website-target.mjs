// P682 (Owner 2026-11-26 "It take 40 secs to show the website option"): the Session menu's Website item and the
// "Open Website" shortcut use one /session/status (which already carries this Session's website) and never
// /agents/catalog; the last known target shows at once and survives a failed refresh; a never-found target is
// queried again when the connection comes back or moves to WebRTC, with one query at a time.
// The real store (oysterunWebsiteTargetStore.ts) and the real status-to-target function are compiled with esbuild.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webChatRoot = path.join(repoRoot, "dev/client/web-chat");
const read = (relative) => readFileSync(path.join(webChatRoot, relative), "utf8");
const storeSource = read("src/oysterun/oysterunWebsiteTargetStore.ts");
const clientSource = read("src/oysterun/OysterunHostClient.ts");
const headerSource = read("src/app/features/room/RoomViewHeader.tsx");
const shortcutSource = read("src/oysterun/OysterunShortcutController.tsx");
const { transform } = await import(pathToFileURL(createRequire(path.join(webChatRoot, "package.json")).resolve("esbuild")).href);

const { code: storeCode } = await transform(storeSource, { loader: "ts", format: "esm", target: "es2020" });
const { createOysterunWebsiteTargetStore } = await import(`data:text/javascript;base64,${Buffer.from(storeCode).toString("base64")}`);

const slice = (source, startMarker) => {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, startMarker);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
};
const helpers = [
  slice(clientSource, "function buildOysterunRouteCAgentSitePrefix("),
  slice(clientSource, "function normalizeOysterunRouteCWebsiteEntryPath("),
  slice(clientSource, "export function oysterunRouteCWebsiteTargetFromStatus(").replace("export function", "function"),
].join("\n");
const { code: helperCode } = await transform(helpers, { loader: "ts", target: "es2020" });
// eslint-disable-next-line no-new-func
const targetFromStatus = new Function("window", `${helperCode}\nreturn oysterunRouteCWebsiteTargetFromStatus;`)(
  { location: { origin: "https://host.example" } });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const target = (agentId) => ({ agentId, entryPath: `/sites/${agentId}/`, access: "public", source: "session_status_website" });

function harness() {
  const calls = [];
  const responses = [];
  let connectionListener = null;
  let session = "session-a";
  const store = createOysterunWebsiteTargetStore({
    query: (sessionId) => {
      calls.push(sessionId);
      const next = responses.shift() || { value: target("agent-a") };
      return new Promise((resolve, reject) => setTimeout(() => (next.error ? reject(next.error) : resolve(next.value)), next.delayMs ?? 5));
    },
    currentSessionId: () => session,
    subscribeConnection: (listener) => { connectionListener = listener; return () => {}; },
  });
  return {
    store, calls, responses,
    connection: (status) => connectionListener?.(status),
    switchTo: (id) => { session = id; },
  };
}

test("P682 the target comes from /session/status alone, the same URL and access the catalog gave", () => {
  const website = {
    available: true, entry_path: "/sites/agent-a/", canonical_entry_path: "/sites/agent-a/", access: "password",
    route_prefix: "/sites/", root: "/x", password_configured: true,
  };
  assert.deepEqual(targetFromStatus({ agent_id: "agent-a", website }),
    { agentId: "agent-a", entryPath: "/sites/agent-a/", access: "password", source: "session_status_website" });
  assert.equal(targetFromStatus({ agent_id: "agent-a", website: { ...website, available: false } }), undefined);
  assert.equal(targetFromStatus({ agent_id: "agent-a", website: null }), undefined);
  assert.throws(() => targetFromStatus({ agent_id: "agent-a", website: { ...website, canonical_entry_path: "/sites/other/" } }));
  const fn = slice(clientSource, "export async function getOysterunRouteCHostCurrentWebsiteTarget(");
  assert.doesNotMatch(fn, /agents\/catalog/);
  assert.match(fn, /oysterunRouteCWebsiteTargetFromStatus\(await getOysterunRouteCHostSessionStatus\(\)\)/);
  // The Host builds both from the same buildAgentWebsiteMetadata.
  const server = readFileSync(path.join(repoRoot, "host-service/server.mjs"), "utf8");
  const sessionWebsite = slice(server, "function buildSessionWebsiteMetadata(");
  assert.match(sessionWebsite, /buildAgentWebsiteMetadata\(/);
  assert.match(server, /website: buildSessionWebsiteMetadataForClaims\(session, claims\),/);
});

test("P682 Session-status reads at chat entry share one request; only the Website target reuses a fresh answer", () => {
  const shared = slice(clientSource, "function sharedOysterunSessionStatus(");
  assert.match(shared, /const existing = sessionStatusInFlight\.get\(sessionId\);\n\s+if \(existing\) return existing;/);
  assert.match(slice(clientSource, "export async function getOysterunRouteCHostSessionStatus("),
    /return sharedOysterunSessionStatus\(requiredHostSessionRoute\(\)\.sessionId\);/);
  assert.match(slice(clientSource, "export async function getOysterunCurrentSessionFolder("), /sharedOysterunSessionStatus\(route\.sessionId\)/);
  assert.match(slice(clientSource, "export async function getOysterunHostSessionModelSwitch("), /sharedOysterunSessionStatus\(sessionId\)/);
  assert.equal((clientSource.match(/reuseSettledMs: 3_000/g) || []).length, 1, "only the Website target reuses a settled answer");
  assert.equal((clientSource.match(/`\/session\/status\?/g) || []).length, 1, "one place in the client sends /session/status");
});

test("P682 known target shows at once while the refresh hangs; a failed refresh keeps it; a successful one may remove it", async () => {
  const h = harness();
  await h.store.refresh("session-a");
  assert.deepEqual(h.store.getKnown("session-a"), { known: true, target: target("agent-a") });
  h.responses.push({ value: target("agent-a"), delayMs: 300 });
  const hanging = h.store.refresh("session-a");
  assert.deepEqual(h.store.getKnown("session-a").target, target("agent-a"), "shown at once while the menu's refresh hangs");
  await hanging;
  h.responses.push({ error: new Error("Tunnel read timed out") });
  await assert.rejects(h.store.refresh("session-a"));
  assert.deepEqual(h.store.getKnown("session-a").target, target("agent-a"), "a failure does not remove it");
  h.responses.push({ value: undefined });
  await h.store.refresh("session-a");
  assert.deepEqual(h.store.getKnown("session-a"), { known: true, target: undefined }, "website turned off: removed");
});

test("P682 a refresh while one is running sends no second query", async () => {
  const h = harness();
  h.responses.push({ value: target("agent-a"), delayMs: 100 });
  const first = h.store.refresh("session-a");
  const second = h.store.refresh("session-a");
  assert.equal(first, second);
  await first;
  assert.deepEqual(h.calls, ["session-a"]);
});

test("P682 switching Session does not reuse the previous Session's website", async () => {
  const h = harness();
  await h.store.refresh("session-a");
  assert.deepEqual(h.store.getKnown("session-b"), { known: false });
  h.responses.push({ value: undefined });
  await h.store.refresh("session-b");
  assert.equal(h.store.getKnown("session-b").target, undefined);
  assert.deepEqual(h.store.getKnown("session-a").target, target("agent-a"));
});

test("P682 never found + query failed: re-queried when WebRTC connects, without reopening the menu", async () => {
  const h = harness();
  let notified = 0;
  h.store.subscribe(() => { notified += 1; });
  h.connection({ active_path_kind: "bootstrap", connection_state: "connected" });
  h.responses.push({ error: new Error("Tunnel read timed out") });
  await assert.rejects(h.store.refresh("session-a"));
  assert.equal(h.store.getKnown("session-a").known, false);
  assert.equal(h.store.getKnown("session-a").target, undefined);
  h.connection({ active_path_kind: "bootstrap", connection_state: "connected" });
  await sleep(20);
  assert.equal(h.calls.length, 1, "no re-query while the path has not changed");
  h.connection({ active_path_kind: "webrtc", connection_state: "connected" }); // "WebRTC promotion: Idle"
  await sleep(30);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.store.getKnown("session-a").target, target("agent-a"));
  assert.ok(notified >= 2, "the open menu is told and shows Website");
  // Once known, a later reconnect does not query again by itself.
  h.connection({ active_path_kind: "bootstrap", connection_state: "reconnecting" });
  h.connection({ active_path_kind: "webrtc", connection_state: "connected" });
  await sleep(30);
  assert.equal(h.calls.length, 2);
});

test("P682 the menu and the shortcut use the shared store; opening the menu does not hide the known Website", () => {
  assert.doesNotMatch(headerSource, /getOysterunRouteCHostCurrentWebsiteTarget|setRouteCWebsiteTarget\(undefined\);\n\s+\}\);\n\s+\};/);
  const openMenu = headerSource.slice(headerSource.indexOf("const handleOpenMenu"), headerSource.indexOf("const handleOpenPinMenu"));
  assert.match(openMenu, /refreshOysterunRouteCWebsiteTarget\(websiteTargetSessionId\)/);
  assert.doesNotMatch(openMenu, /setRouteCWebsiteTarget\(undefined\)/, "a failed refresh never clears it");
  assert.match(headerSource, /subscribeOysterunRouteCWebsiteTarget\(apply\)/);
  assert.match(shortcutSource, /getKnownOysterunRouteCWebsiteTarget\(currentSessionId\)/);
  assert.match(shortcutSource, /refreshOysterunRouteCWebsiteTarget\(currentSessionId\)/);
  assert.doesNotMatch(shortcutSource, /getOysterunRouteCHostCurrentWebsiteTarget/);
  assert.match(clientSource, /if \(status\.session_id !== sessionId\) throw new Error\('Website target answer is for another Session\.'\);/);
});
