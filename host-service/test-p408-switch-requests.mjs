// P408 requirements 1-4: entering a Session that is not warm sends only its catch-up sync once the page has
// started one client (versions, push rules and the sync filter are reused). Real matrix-js-sdk (the web-chat
// lock) against a fake Host facade that answers like the real one: one fixed filter id for every token, a
// GET of it returns a room-specific definition (so the SDK creates it again), synthetic no-op push rules.
// "Without the page cache" is today's behaviour: every new client asks for all of them.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createClient, MemoryStore, Filter } = await import(
  pathToFileURL(join(root, "dev/client/web-chat/node_modules/matrix-js-sdk/lib/index.js")).href
);
const { createMatrixPageStartupCache } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/matrix-page-startup-cache.mjs")).href
);

const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};
const FILTER_ID = "oysterun_bound_room_lazyload_filter";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function createLocalStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

// One page: one localStorage, and (when enabled) one startup cache shared by its clients.
function createPage({ cached }) {
  const localStorage = createLocalStorage();
  const cache = cached ? createMatrixPageStartupCache() : null;
  return {
    async startSession(n) {
      const userId = `@oysterun-agent-s${n}:oysterun.local`;
      const roomId = `!room${n}:oysterun.local`;
      const requests = [];
      let syncs = 0;
      const facade = async (url, init = {}) => {
        const parsed = new URL(url);
        const method = String(init.method || "GET").toUpperCase();
        requests.push(`${method} ${parsed.pathname.replace(/@[^/]+/, "@user").replace(/\/filter\/[^/]+$/, "/filter/:id")}`);
        if (parsed.pathname === "/_matrix/client/versions") return json({ versions: ["v1.11"] });
        if (parsed.pathname === "/_matrix/client/v3/pushrules/") {
          return json({ global: { override: [], content: [], room: [], sender: [], underride: [] } });
        }
        if (/\/filter$/.test(parsed.pathname) && method === "POST") return json({ filter_id: FILTER_ID });
        if (/\/filter\/[^/]+$/.test(parsed.pathname)) {
          return json({ room: { rooms: [roomId], timeline: { limit: 30 } } });
        }
        if (parsed.pathname.endsWith("/sync")) {
          syncs += 1;
          if (syncs > 1) await new Promise((resolve) => setTimeout(resolve, 200));
          return json({
            next_batch: `s${n}_${syncs}`,
            rooms: { join: { [roomId]: {
              state: { events: [
                { event_id: `$c${n}`, type: "m.room.create", state_key: "", sender: userId, origin_server_ts: 1, content: { creator: userId } },
                { event_id: `$m${n}`, type: "m.room.member", state_key: userId, sender: userId, origin_server_ts: 2, content: { membership: "join" } },
              ] },
              timeline: { events: syncs === 1 ? [{ event_id: `$t${n}`, type: "m.room.message", sender: userId, origin_server_ts: 3, content: { msgtype: "m.text", body: "latest" } }] : [], prev_batch: "p", limited: false },
              ephemeral: { events: [] }, account_data: { events: [] },
            } } },
          });
        }
        return json({});
      };
      const mx = createClient({
        baseUrl: "https://host.example",
        accessToken: `oysterun_facade_${n}`,
        userId,
        deviceId: `D${n}`,
        store: new MemoryStore({ localStorage }),
        timelineSupport: true,
        fetchFn: cache ? cache.startupFetch(facade) : facade,
      });
      const seeded = cache ? cache.seedSyncFilter(mx, userId, Filter) : false;
      const synced = new Promise((resolve) => mx.on("sync", (state) => state === "SYNCING" && resolve()));
      await mx.startClient({ lazyLoadMembers: true });
      await synced;
      // Capabilities are fetched in the background by matrix-js-sdk (not awaited before the sync).
      const beforeLatest = requests
        .slice(0, requests.findIndex((r) => r.endsWith("/sync")) + 1)
        .filter((r) => !r.endsWith("/capabilities"));
      const shown = mx.getRoom(roomId)?.getLiveTimeline().getEvents().some((e) => e.getContent().body === "latest");
      mx.stopClient();
      return { beforeLatest, seeded, shown };
    },
  };
}

const startupPaths = (list) => list.filter((r) => !r.endsWith("/sync"));

const today = createPage({ cached: false });
const t1 = await today.startSession(1);
const t2 = await today.startSession(2);
const t3 = await today.startSession(3);
console.log("today", JSON.stringify({ first: t1.beforeLatest, second: t2.beforeLatest }));
check(
  "today: every new Session's client asks versions, push rules and the filter before its sync",
  [t2, t3].every((t) => ["GET /_matrix/client/versions", "GET /_matrix/client/v3/pushrules/"].every((p) => t.beforeLatest.includes(p)) && t.beforeLatest.some((r) => r.includes("/filter"))),
  { second: t2.beforeLatest, third: t3.beforeLatest }
);

const page = createPage({ cached: true });
const p1 = await page.startSession(1);
const p2 = await page.startSession(2);
const p3 = await page.startSession(3);
console.log("page cache", JSON.stringify({ first: p1.beforeLatest, second: p2.beforeLatest, third: p3.beforeLatest }));
check(
  "page cache: the first Session's client still asks versions, push rules and the filter once",
  ["GET /_matrix/client/versions", "GET /_matrix/client/v3/pushrules/"].every((p) => p1.beforeLatest.includes(p)) && p1.beforeLatest.some((r) => r.includes("/filter")),
  p1.beforeLatest
);
check(
  "page cache: later Sessions' clients send only their sync (no versions, push rules or filter request)",
  [p2, p3].every((p) => startupPaths(p.beforeLatest).length === 0 && p.beforeLatest.length === 1 && p.beforeLatest[0].endsWith("/sync")),
  { second: p2.beforeLatest, third: p3.beforeLatest }
);
check("page cache: later clients were given the page's sync filter", p2.seeded && p3.seeded, { p2: p2.seeded, p3: p3.seeded });
check("every client reached SYNCING with the latest message in its room", [t1, t2, t3, p1, p2, p3].every((x) => x.shown), null);

// A failed startup answer is not reused.
{
  const cache = createMatrixPageStartupCache();
  let calls = 0;
  const flaky = async () => { calls += 1; return calls === 1 ? json({ errcode: "M_UNKNOWN" }, 502) : json({ versions: ["v1.11"] }); };
  const f = cache.startupFetch(flaky);
  const a = await f("https://host.example/_matrix/client/versions");
  const b = await f("https://host.example/_matrix/client/versions");
  const c = await f("https://host.example/_matrix/client/versions");
  check("a failed versions answer is asked again; the next success is reused", a.status === 502 && b.status === 200 && c.status === 200 && calls === 2, { calls, a: a.status, b: b.status });
  const other = await f("https://host.example/_matrix/client/v3/sync?since=x");
  check("other requests pass through untouched", other.status === 200 && calls === 3, calls);
}

// A reopened page can show the saved versions while its single live check is pending.
{
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: createLocalStorage() });
  const url = "https://host.example/_matrix/client/versions";
  const old = createMatrixPageStartupCache();
  await old.startupFetch(async () => json({ versions: ["v1.9"] }))(url);
  let finish;
  let checks = 0;
  const reopened = createMatrixPageStartupCache();
  const read = reopened.startupFetch(() => {
    checks += 1;
    return new Promise(resolve => { finish = resolve; });
  });
  const before = await Promise.all([read(url), read(url)]);
  check("loader and client share one check while both get saved versions",
    checks === 1 && (await Promise.all(before.map(r => r.json()))).every(v => v.versions[0] === "v1.9"), checks);
  finish(json({ versions: ["v1.11"] }));
  await new Promise(resolve => setImmediate(resolve));
  const fresh = await (await read(url)).json();
  check("background check replaces saved versions", fresh.versions[0] === "v1.11" && checks === 1, fresh);
  delete globalThis.localStorage;
}

const failed = results.filter((r) => !r.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
process.exit(failed.length ? 1 : 0);
