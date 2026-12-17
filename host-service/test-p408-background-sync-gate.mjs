// P408: on a Direct Host address warm clients' background /sync long-polls take turns in 2 slots, so the
// browser's 6 connections per origin are never all held by them; the shown Session is never held back; a
// background client waiting for its turn is "behind" and goes at once when shown.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createBackgroundSyncGate, DIRECT_BACKGROUND_SYNC_SLOTS } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/background-sync-gate.mjs")).href
);
const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// A fake long-poll: each /sync stays open until finished by the test.
function longPollServer() {
  const open = [];
  const fetchFn = (url) => new Promise((resolve) => open.push({ url, finish: () => resolve(new Response("{}")) }));
  return { fetchFn, open };
}

check("2 background slots on a Direct Host address", DIRECT_BACKGROUND_SYNC_SLOTS === 2, DIRECT_BACKGROUND_SYNC_SLOTS);
{
  const gate = createBackgroundSyncGate();
  const server = longPollServer();
  const clients = [1, 2, 3, 4, 5].map(() => gate.client());
  const fetches = clients.map((c) => c.wrapFetch(server.fetchFn));
  clients.forEach((c) => c.setBackground(true));
  fetches.forEach((f, i) => void f(`https://h/_matrix/client/v3/sync?since=s${i}&timeout=30000`));
  await tick();
  check("5 warm clients: only 2 background long-polls are open", server.open.length === 2 && gate.status().waiting === 3, gate.status());
  check("the waiting ones are behind", clients.filter((c) => c.isBehind()).length === 3, clients.map((c) => c.isBehind()));
  const shown = gate.client();
  void shown.wrapFetch(server.fetchFn)("https://h/_matrix/client/v3/sync?since=x&timeout=30000");
  await tick();
  check("the shown Session's sync is never held back", server.open.length === 3, server.open.length);
  void fetches[0]("https://h/_matrix/client/v3/rooms/!r/messages");
  await tick();
  check("non-sync requests of a background client pass at once", server.open.length === 4, server.open.length);
  const behind = clients.findIndex((c) => c.isBehind());
  clients[behind].setBackground(false);
  await tick();
  check("switching to a behind client sends its sync at once (no slot needed)", server.open.length === 5 && !clients[behind].isBehind() && gate.status().waiting === 2, gate.status());
  check("that promoted sync is an immediate catch-up (timeout=0, not a 30 s long-poll)", /[?&]timeout=0(&|$)/.test(server.open[4].url) && server.open[4].url.includes(`since=s${behind}`), server.open[4].url);
  server.open[0].finish();
  await tick();
  check("a finished long-poll hands its slot to the next waiting client", server.open.length === 6 && gate.status().waiting === 1 && gate.status().active === 2, gate.status());
}
{
  // matrix-js-sdk may pass a URL object: the promoted catch-up is still timeout=0.
  const gate = createBackgroundSyncGate({ maxConcurrent: 1 });
  const server = longPollServer();
  const [a, b] = [gate.client(), gate.client()];
  a.setBackground(true);
  b.setBackground(true);
  void a.wrapFetch(server.fetchFn)(new URL("https://h/_matrix/client/v3/sync?since=a&timeout=30000"));
  void b.wrapFetch(server.fetchFn)(new URL("https://h/_matrix/client/v3/sync?since=b&timeout=30000"));
  await tick();
  b.setBackground(false);
  await tick();
  const sent = String(server.open[1]?.url);
  check("a promoted URL-object request is also an immediate catch-up", sent.includes("since=b") && /[?&]timeout=0(&|$)/.test(sent), sent);
}
{
  const gate = createBackgroundSyncGate({ maxConcurrent: Infinity });
  const server = longPollServer();
  const clients = [1, 2, 3, 4, 5].map(() => gate.client());
  clients.forEach((c) => c.setBackground(true));
  clients.forEach((c, i) => void c.wrapFetch(server.fetchFn)(`https://h/_matrix/client/v3/sync?since=${i}`));
  await tick();
  check("Managed transport (no connection limit): all 5 warm clients stay connected", server.open.length === 5 && clients.every((c) => !c.isBehind()), server.open.length);
}
// Real matrix-js-sdk: the shown Session's long-poll is ended when it is parked (Direct), the SDK takes the
// "nothing new" answer, stays SYNCING, and its next request resumes from the same since token.
{
  const { createClient, MemoryStore } = await import(
    pathToFileURL(join(root, "dev/client/web-chat/node_modules/matrix-js-sdk/lib/index.js")).href
  );
  const gate = createBackgroundSyncGate({ maxConcurrent: 1 });
  const view = gate.client();
  const syncs = [];
  let n = 0;
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const fetchFn = view.wrapFetch(async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith("/sync")) {
      syncs.push({ since: parsed.searchParams.get("since"), at: Date.now() });
      n += 1;
      if (n === 1) return json({ next_batch: "s1", rooms: { join: {} } });
      // A long-poll with nothing new: the Host would hold it for 30 s.
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(json({ next_batch: `s${n}`, rooms: { join: {} } })), 30000);
        init.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("aborted", "AbortError")); });
      });
    }
    if (parsed.pathname.endsWith("/filter") && init.method === "POST") return json({ filter_id: "f" });
    if (parsed.pathname.endsWith("/versions")) return json({ versions: ["v1.11"] });
    return json({});
  });
  const mx = createClient({ baseUrl: "https://h", accessToken: "t", userId: "@u:x", deviceId: "D", store: new MemoryStore(), fetchFn });
  const errors = [];
  mx.on("sync", (state) => { if (state === "ERROR" || state === "RECONNECTING") errors.push(state); });
  await mx.startClient();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const before = syncs.length;
  const parkedAt = Date.now();
  view.setBackground(true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  check(
    "parking ends the open long-poll at once; the next request resumes from the same since token",
    syncs.length === before + 1 && syncs.at(-1).since === syncs.at(-2).since && syncs.at(-1).at - parkedAt < 250,
    syncs
  );
  check("the SDK stays SYNCING (no error, no reconnect)", mx.getSyncState() === "SYNCING" && errors.length === 0, { state: mx.getSyncState(), errors });
  mx.stopClient();
}
{
  let thrown = null;
  try { createBackgroundSyncGate({ maxConcurrent: 0 }); } catch (error) { thrown = error; }
  check("the gate needs a positive slot count (fails fast)", thrown instanceof Error, String(thrown));
}
const failed = results.filter((r) => !r.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
process.exit(failed.length ? 1 : 0);
