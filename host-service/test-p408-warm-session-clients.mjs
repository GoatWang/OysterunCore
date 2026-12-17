// P408 requirements 1-2 (Owner Q1 A): the Chat page keeps the clients of the 5 most recently left Sessions
// warm; the least recently used goes beyond 5; a stopped / no-longer-live Session's client, a rejected token
// and page teardown retire it; switching to a warm Session takes it out of the pool.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { createWarmSessionClientPool, isWarmSessionClientUsable, WARM_SESSION_CLIENT_LIMIT } = await import(
  pathToFileURL(join(root, "dev/client/connectivity/warm-session-clients.mjs")).href
);

const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

check("the warm limit is 5 (Owner Q1 A)", WARM_SESSION_CLIENT_LIMIT === 5, WARM_SESSION_CLIENT_LIMIT);
{
  const retired = [];
  const pool = createWarmSessionClientPool({ retire: (entry, reason) => retired.push([entry.sessionId, reason]) });
  for (const id of ["s1", "s2", "s3", "s4", "s5"]) pool.park(id, { client: id });
  check("5 left Sessions stay warm", same(pool.sessionIds(), ["s1", "s2", "s3", "s4", "s5"]) && retired.length === 0, pool.sessionIds());
  pool.park("s6", { client: "s6" });
  check("a 6th: the least recently left (s1) is retired", same(retired, [["s1", "limit"]]) && same(pool.sessionIds(), ["s2", "s3", "s4", "s5", "s6"]), { retired, ids: pool.sessionIds() });
  const taken = pool.take("s3");
  check("switching to a warm Session takes its client out of the pool (it is current now)", taken?.client === "s3" && !pool.has("s3") && pool.size === 4, pool.sessionIds());
  check("take of a Session that is not warm returns nothing", pool.take("s9") === undefined, null);
  pool.park("s2", { client: "s2-again" });
  check("parking a Session again makes it the most recent (old entry retired once)", same(pool.sessionIds(), ["s4", "s5", "s6", "s2"]) && same(retired.at(-1), ["s2", "replaced"]), { ids: pool.sessionIds(), retired });
  pool.retainLive(["s4", "s2", "other"]);
  check("Sessions no longer live are retired", same(pool.sessionIds(), ["s4", "s2"]) && retired.filter(([, r]) => r === "session_not_live").map(([id]) => id).sort().join() === "s5,s6", { ids: pool.sessionIds(), retired });
  check("a rejected token drops that Session's client", pool.drop("s4", "token_rejected") === true && !pool.has("s4") && same(retired.at(-1), ["s4", "token_rejected"]), retired);
  pool.clear("client_root_unmount");
  check("page teardown retires every warm client", pool.size === 0 && same(retired.at(-1), ["s2", "client_root_unmount"]), retired);
}
{
  let thrown = null;
  try { createWarmSessionClientPool({}); } catch (error) { thrown = error; }
  check("the pool requires a retire function (fails fast)", thrown instanceof Error, String(thrown));
}
check(
  "a warm client is usable only while running, holding its room, and its sync loop is alive",
  isWarmSessionClientUsable({ clientRunning: true, syncState: "SYNCING", hasRoom: true }) &&
    isWarmSessionClientUsable({ clientRunning: true, syncState: "RECONNECTING", hasRoom: true }) &&
    !isWarmSessionClientUsable({ clientRunning: true, syncState: "ERROR", hasRoom: true }) &&
    !isWarmSessionClientUsable({ clientRunning: true, syncState: "STOPPED", hasRoom: true }) &&
    !isWarmSessionClientUsable({ clientRunning: false, syncState: "SYNCING", hasRoom: true }) &&
    !isWarmSessionClientUsable({ clientRunning: true, syncState: "SYNCING", hasRoom: false }) &&
    !isWarmSessionClientUsable({ clientRunning: true, syncState: null, hasRoom: true }),
  null
);

const failed = results.filter((r) => !r.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
if (failed.length) process.exit(1);
