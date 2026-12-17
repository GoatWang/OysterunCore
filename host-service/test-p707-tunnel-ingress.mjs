import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { deriveManagedTunnelRuntimeStatus } from "./connectivity/managed-tunnel-runtime-status.mjs";
import { managedIngressFailure, openManagedTunnelIngress } from "./managed-tunnel-ingress.mjs";
import { isCookieMutationAllowed, requestOwnOrigin } from "./site-origin.mjs";

test("only the matching frpc socket and this Host's current name restore the public origin", async () => {
  const permanent = "h-aaaaaaaaaaaaaaaa.tunnel.oysterun.com";
  const custom = "current.tunnel.oysterun.com";
  const permanentSite = permanent.replace(".tunnel", "--sites.tunnel");
  const customSite = custom.replace(".tunnel", "--sites.tunnel");
  const names = { managed_hostname: permanent, custom_hostname: custom };
  function listener() {
    return createServer((req, res) => {
      res.end(JSON.stringify({
        origin: requestOwnOrigin(req.headers),
        allowed: isCookieMutationAllowed({ method: req.method, headers: req.headers, dashboardCookiePresent: true }),
      }));
    });
  }
  const dashboard = listener();
  const sites = listener();
  const ingress = await openManagedTunnelIngress(dashboard, sites, () => names);
  try {
    await Promise.all([dashboard, sites].map(server =>
      new Promise(resolve => server.listen(0, "127.0.0.1", resolve))));
    async function check(target, incoming, carry, expected) {
      const result = await new Promise((resolve, reject) => {
        const connection = request({
          ...target, method: "POST", agent: false,
          headers: { Host: incoming, Origin: `https://${carry}`, "X-Forwarded-Proto": "https",
            "X-Forwarded-Host": incoming, "X-Oysterun-Public-Host": carry },
        }, response => {
          let body = "";
          response.on("data", chunk => { body += chunk; });
          response.on("end", () => resolve(JSON.parse(body)));
        });
        connection.on("error", reject);
        connection.end();
      });
      assert.equal(result.origin, `https://${expected}`);
      assert.equal(result.allowed, expected === carry);
    }
    const dashboardSocket = { socketPath: ingress.paths.dashboard };
    const sitesSocket = { socketPath: ingress.paths.sites };
    await check(dashboardSocket, permanent, custom, custom);
    await check(sitesSocket, permanentSite, customSite, customSite);
    await check({ host: "127.0.0.1", port: dashboard.address().port }, permanent, custom, permanent);
    await check({ host: "127.0.0.1", port: sites.address().port }, permanentSite, customSite, permanentSite);
    await check(dashboardSocket, permanent, customSite, permanent);
    await check(sitesSocket, permanentSite, custom, permanentSite);
    await check(dashboardSocket, permanent, "unknown.tunnel.oysterun.com", permanent);
    names.custom_hostname = "renamed.tunnel.oysterun.com";
    await check(dashboardSocket, permanent, custom, permanent);
  } finally {
    await ingress.close();
    await Promise.all([dashboard, sites].map(server => new Promise(resolve => server.close(resolve))));
  }
});

test("a restarted Host cleans its crashed listener and preserves concurrent live listeners", async () => {
  const key = randomUUID();
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { openManagedTunnelIngress } from ${JSON.stringify(new URL("./managed-tunnel-ingress.mjs", import.meta.url).href)};
    import { createServer } from "node:http";
    const ingress = await openManagedTunnelIngress(createServer(), null, () => null, process.argv[1]);
    process.send(ingress.paths.dashboard);
  `, key], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  let live, replacement;
  try {
    const [socket] = await Promise.race([once(child, "message"), exited.then(() => { throw Error("listener exited before startup"); })]);
    live = await openManagedTunnelIngress(createServer(), null, () => null, key);
    assert.ok(existsSync(socket));
    child.kill("SIGKILL");
    await exited;
    assert.ok(existsSync(socket));
    replacement = await openManagedTunnelIngress(createServer(), null, () => null, key);
    assert.equal(existsSync(dirname(socket)), false);
    assert.ok(existsSync(live.paths.dashboard));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    await replacement?.close();
    await live?.close();
  }
  assert.equal(existsSync(dirname(replacement.paths.dashboard)), false);
});

test("ingress startup failure is observable without publishing a working route", () => {
  const tunnelStatus = managedIngressFailure(Object.assign(new Error("private file path"), { code: "EACCES" }));
  const status = deriveManagedTunnelRuntimeStatus({ enabled: true, persistedStatus: "ready",
    persistedEndpoint: "https://example.invalid", tunnelStatus });
  assert.equal(status.reason, "ingress_unavailable");
  assert.equal(status.status, "pending");
  assert.equal(status.endpoint, null);
  assert.equal(tunnelStatus.alive, false);
  assert.match(status.detail, /EACCES/);
  assert.doesNotMatch(status.detail, /private file path/);
});
