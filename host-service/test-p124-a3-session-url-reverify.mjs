// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import {
  P86_CLI_CONTRACT,
  dispatchProductCommand,
} from "./cli/product-cli.mjs";

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

async function testExplicitSessionUrlUsesRuntimeProductPath() {
  const calls = [];
  const result = await dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "sessions",
    action: "url",
    rest: [],
    options: { sessionId: "requested-session" },
    env: {
      OYSTERUN_HOST_ORIGIN: "http://127.0.0.1:2322",
      OYSTERUN_SESSION_ID: "actor-session",
      OYSTERUN_CAPABILITY_TOKEN: "runtime-token",
    },
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health; a route-less test Host reports none.
      if (new URL(url).pathname === "/health") return response(200, {});
      calls.push({ url, init });
      return response(200, {
        session_id: "requested-session",
        agent_id: "requested-agent",
        status_observed_at: "2026-08-22T00:00:00.000Z",
      });
    },
  });

  assert.equal(result.status, "session_url");
  assert.equal(result.product_path, "/session/status");
  assert.equal(result.session_id, "requested-session");
  assert.equal(result.resolved_session_id, "requested-session");
  // P702: a route-less Host has no shareable address; no link is built from
  // the CLI connection address.
  assert.equal(result.target_url, null);
  assert.equal(result.message, "This Host has no shareable address.");
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "http://127.0.0.1:2322/session/status?session_id=requested-session"
  );
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.headers.Authorization, "Bearer runtime-token");
  assert.equal(calls[0].init.headers["X-Oysterun-Capability-Auth"], "runtime");
}

async function testExplicitSessionUrlRejectsSubstitutedStatusId() {
  await assert.rejects(
    () =>
      dispatchProductCommand({ transport: FETCH_ROUTE,
        module: "sessions",
        action: "url",
        rest: [],
        options: {
          sessionId: "requested-session",
          host: "http://127.0.0.1:2322",
          token: "dashboard-token",
        },
        env: {},
        fetchFn: async () =>
          response(200, {
            session_id: "different-session",
            agent_id: "different-agent",
          }),
      }),
    /resolved session id does not match requested session id/
  );
}

async function main() {
  await testExplicitSessionUrlUsesRuntimeProductPath();
  await testExplicitSessionUrlRejectsSubstitutedStatusId();
  console.log(`${P86_CLI_CONTRACT} P124 A3 session URL reverify PASS`);
}

await main();
