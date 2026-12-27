// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { dispatchProductCommand } from "./cli/product-cli.mjs";

// P702 verifies a loopback Host through its listener binding. This test checks the request each command sends, not
// the Host route, so it uses the CLI's in-process route seam (argv and the environment cannot reach it) to send the
// request to the given origin through the fake fetch.
const viaFetchRoute = {
  route: (spec, { fetchFn }) => ({ hostId: null, permanent: spec.origin, request: (path, init) => fetchFn(spec.origin + path, { ...init, redirect: "error" }) }),
};
import {
  FrpAgent,
  validateManagedRoute,
} from "./frp-agent.mjs";
import {
  buildWebsiteCanonicalUrlPayload,
  normalizeWebsiteDeliverablePath,
} from "./website-canonical-url.mjs";

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
  };
}

const routePayload = {
  host_id: "host-p130",
  route_id: "route-p130",
  route_token: "pabc2345efgh5672",
  managed_endpoint: "https://h-pabc2345efgh5672.tunnel.oysterun.com",
  route_epoch: 4,
  status: "healthy",
  healthy: true,
  connector_last_seen_at: "2026-08-29T14:10:00Z",
};
const activeRoute = validateManagedRoute(routePayload, {
  deviceId: "host-p130",
});
const routeReadback = {
  origin_kind: "registered_oysterun_managed_tunnel",
  canonical_origin: routePayload.managed_endpoint,
  host_id: routePayload.host_id,
  route_id: routePayload.route_id,
  route_epoch: routePayload.route_epoch,
  status: "healthy",
  healthy: true,
  connector_last_seen_at: routePayload.connector_last_seen_at,
};

const siteRoot = mkdtempSync(path.join(os.tmpdir(), "oysterun-p130-site-"));
try {
  writeFileSync(path.join(siteRoot, "index.html"), "<h1>Posts</h1>\n");
  mkdirSync(path.join(siteRoot, "posts", "managed-url"), { recursive: true });
  writeFileSync(
    path.join(siteRoot, "posts", "managed-url", "index.html"),
    "<h1>Managed URL</h1>\n",
  );
  mkdirSync(path.join(siteRoot, "reports"), { recursive: true });
  writeFileSync(
    path.join(siteRoot, "reports", "summary.html"),
    "<h1>Summary</h1>\n",
  );

  const post = buildWebsiteCanonicalUrlPayload({
    projectId: "P130 Site",
    siteRoot,
    requestedPath: "posts/managed-url/",
    routeReadback,
  });
  assert.deepEqual(post, {
    status: "website_url",
    origin_kind: "registered_oysterun_managed_tunnel",
    // P744: website links name the Host's websites address.
    canonical_origin: "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com",
    canonical_path: "/sites/P130%20Site/posts/managed-url/",
    canonical_url:
      "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com/sites/P130%20Site/posts/managed-url/",
    index_url:
      "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com/sites/P130%20Site/",
    open_path: "/sites/P130%20Site/posts/managed-url/",
    managed_origin: "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com",
    managed_url:
      "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com/sites/P130%20Site/posts/managed-url/",
    deliverable_kind: "directory_index",
    raw_local_path_returned: false,
  });

  const report = buildWebsiteCanonicalUrlPayload({
    projectId: "p130-site",
    siteRoot,
    requestedPath: "reports/summary.html",
    routeReadback,
  });
  assert.equal(
    report.canonical_url,
    "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com/sites/p130-site/reports/summary.html",
  );
  assert.equal(report.deliverable_kind, "file");

  const home = buildWebsiteCanonicalUrlPayload({
    projectId: "p130-site",
    siteRoot,
    routeReadback,
  });
  assert.equal(
    home.canonical_url,
    "https://h-pabc2345efgh5672--sites.tunnel.oysterun.com/sites/p130-site/",
  );

  for (const unsafePath of [
    "/posts/a/",
    "../posts/a/",
    "posts/%2e%2e/a/",
    "posts%2fa/",
    "posts\\a",
    "https://example.com/a",
    "posts/a?token=secret",
    "posts/a#fragment",
  ]) {
    assert.throws(
      () => normalizeWebsiteDeliverablePath(unsafePath),
      /relative Website route|unsafe segment/,
      unsafePath,
    );
  }
  assert.throws(
    () =>
      buildWebsiteCanonicalUrlPayload({
        projectId: "p130-site",
        siteRoot,
        requestedPath: "posts/missing/",
        routeReadback,
      }),
    /does not exist/,
  );
  assert.throws(
    () =>
      buildWebsiteCanonicalUrlPayload({
        projectId: "p130-site",
        siteRoot,
        requestedPath: "posts/managed-url/",
        routeReadback: { ...routeReadback, healthy: false },
      }),
    /not healthy/,
  );
} finally {
  rmSync(siteRoot, { recursive: true, force: true });
}

const agent = new FrpAgent({
  deviceId: "host-p130",
  backendUrl: "https://api.oysterun.com",
  localPort: 4770,
  heartbeatInterval: 60_000,
  deviceToken: "device-token",
});
agent._alive = true;
agent.route = activeRoute;
let readbackRequest = null;
agent._requestJson = async (requestPath, options) => {
  readbackRequest = { requestPath, options };
  return routePayload;
};
assert.deepEqual(await agent.readRegisteredManagedRoute(), routeReadback);
assert.deepEqual(readbackRequest, {
  requestPath: "/api/connectivity/host/route",
  options: { method: "GET", authorization: "device-token" },
});
agent._requestJson = async () => ({ ...routePayload, route_epoch: 5 });
await assert.rejects(
  () => agent.readRegisteredManagedRoute(),
  /does not match the active route/,
);

const calls = [];
const cliResult = await dispatchProductCommand({
  module: "website",
  action: "url",
  rest: [],
  options: {
    host: "http://127.0.0.1:4770",
    token: "dashboard-token",
    agentId: "p130-site",
    agentFolder: "/Users/example/Projects/P130 Site",
    path: "posts/managed-url/",
  },
  env: {},
    transport: viaFetchRoute,
  fetchFn: async (url, init) => {
    calls.push({ url, init });
    return response(200, {
      status: "website_url",
      canonical_url:
        "https://h-pabc2345efgh5672.tunnel.oysterun.com/sites/p130-site/posts/managed-url/",
      origin_kind: "registered_oysterun_managed_tunnel",
    });
  },
});
assert.equal(cliResult.status, "website_url");
assert.equal(
  calls[0].url,
  "http://127.0.0.1:4770/website/url?agent_id=p130-site&agent_folder=%2FUsers%2Fexample%2FProjects%2FP130+Site&path=posts%2Fmanaged-url%2F",
);

const serverSource = readFileSync(new URL("./server.mjs", import.meta.url), "utf8");
const canonicalUrlSource = readFileSync(
  new URL("./website-canonical-url.mjs", import.meta.url),
  "utf8",
);
const skillSource = readFileSync(
  new URL("../skills/oysterun-website/SKILL.md", import.meta.url),
  "utf8",
);
const scaffoldSource = readFileSync(
  new URL("./templates/agent-site/index.html", import.meta.url),
  "utf8",
);
for (const marker of [
  'path === "/website/url"',
  "buildP86WebsiteUrlPayload",
  "readRegisteredManagedRoute",
]) {
  assert(serverSource.includes(marker), `server missing ${marker}`);
}
assert(canonicalUrlSource.includes("registered_oysterun_managed_tunnel"));
const normalizedSkillSource = skillSource.replace(/\s+/g, " ");
for (const marker of [
  "posts/<slug>/index.html",
  "`index.html` is the posts index",
  "reply with only that page's `canonical_url`",
]) {
  assert(normalizedSkillSource.includes(marker), `Website skill missing ${marker}`);
}
assert(scaffoldSource.includes("data-oysterun-post-index"));
assert(scaffoldSource.includes("data-oysterun-post-list"));

console.log("P130 managed canonical Website URL checks passed");
