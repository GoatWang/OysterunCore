// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";

import { dispatchProductCommand } from "./cli/product-cli.mjs";

// P702 verifies a loopback Host through its listener binding. This test checks the request each command sends, not
// the Host route, so it uses the CLI's in-process route seam (argv and the environment cannot reach it) to send the
// request to the given origin through the fake fetch.
const P133_HOST_ADDRESS = "https://h-p133aaaaaaaaaaaa.tunnel.oysterun.com";
const viaFetchRoute = {
  route: (spec, { fetchFn }) => ({ hostId: null, permanent: spec.origin, request: (path, init) => fetchFn(spec.origin + path, { ...init, redirect: "error" }) }),
};

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

function searchResponse({ limit, nextBatch = null, suffix = "first" }) {
  const result = {
    event_id: `$p133-${suffix}`,
    room_id: "!p133-search:oysterun.local",
    sender: "@p133-agent:oysterun.local",
    origin_server_ts: 1788110776679,
    category: "message.assistant",
    preview: `P133 ${suffix} result`,
    open_path: `/app/sessions/p133-session/chat?focus_event_id=%24p133-${suffix}`,
  };
  return {
    status: "chat_search_results",
    contract: "p133_matrix_search_parity_v1",
    session_id: "p133-session",
    agent_id: "p133-agent",
    query: "P133 needle",
    order_by: "recent",
    limit,
    count: 1,
    results: [result],
    next_batch: nextBatch,
    page: {
      limit,
      returned: 1,
      next_batch: nextBatch,
      has_more: Boolean(nextBatch),
    },
    committed_transcript_truth: "matrix_room_timeline",
    matrix_product_transcript_truth: true,
    host_db_transcript_product_truth: false,
    product_endpoint: "/session/messages/search",
    shared_gui_cli_matrix_search_backend: true,
    pagination_contract: "opaque_next_batch_v1",
  };
}

async function runSearch(options, expected) {
  const calls = [];
  const result = await dispatchProductCommand({
    module: "chat",
    action: "search",
    rest: [],
    options: {
      host: "http://127.0.0.1:4783",
      token: "p133-dashboard-token",
      sessionId: "p133-session",
      agentId: "p133-agent",
      query: "P133 needle",
      ...options,
    },
    env: {},
    transport: viaFetchRoute,
    fetchFn: async (url, init) => {
      // P671: links use the Host address from /health, never the loopback address the CLI reaches it at.
      if (new URL(url).pathname === "/health") return response(200, { host_address: P133_HOST_ADDRESS });
      calls.push({ url, init });
      return response(200, expected.response);
    },
  });
  assert.equal(calls.length, 1, "one CLI invocation must fetch one search page");
  const requestUrl = new URL(calls[0].url);
  assert.equal(requestUrl.pathname, "/session/messages/search");
  assert.equal(requestUrl.searchParams.get("session_id"), "p133-session");
  assert.equal(requestUrl.searchParams.get("agent_id"), "p133-agent");
  assert.equal(requestUrl.searchParams.get("q"), "P133 needle");
  assert.equal(requestUrl.searchParams.get("limit"), expected.limit);
  assert.equal(
    requestUrl.searchParams.get("sender"),
    expected.requestSender ?? null
  );
  assert.equal(
    requestUrl.searchParams.get("next_batch"),
    expected.requestNextBatch
  );
  assert.equal(calls[0].init.headers.Authorization, "Bearer p133-dashboard-token");
  assert.equal(result.product_endpoint, "/session/messages/search");
  assert.equal(result.shared_gui_cli_matrix_search_backend, true);
  assert.equal(result.pagination_contract, "opaque_next_batch_v1");
  assert.equal(result.count, 1);
  assert.equal(
    result.results[0].open_url,
    `${P133_HOST_ADDRESS}${expected.response.results[0].open_path}`
  );
  return result;
}

const firstPage = await runSearch(
  { sender: "@p133-agent:oysterun.local" },
  {
    limit: "20",
    requestSender: "@p133-agent:oysterun.local",
    requestNextBatch: null,
    response: searchResponse({ limit: 20, nextBatch: "routec_s42" }),
  }
);
assert.equal(firstPage.next_batch, "routec_s42");

const continuation = await runSearch(
  {
    topN: "5",
    nextBatch: firstPage.next_batch,
    sender: "@p133-agent:oysterun.local",
  },
  {
    limit: "5",
    requestSender: "@p133-agent:oysterun.local",
    requestNextBatch: "routec_s42",
    response: searchResponse({ limit: 5, suffix: "second" }),
  }
);
assert.equal(continuation.next_batch, null);

console.log("P133 CLI Matrix search focused assertions PASS");
