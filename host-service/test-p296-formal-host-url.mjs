#!/usr/bin/env node
// P296: one formal Host URL (the registered Tunnel URL); the connection_mode
// option, configurable Direct URL, username input and `setup --local` are
// retired. Old values stay readable and are never used as the Host address.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { FETCH_ROUTE } from "./cli-test-route.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const formalUrl = "https://h-p296.tunnel.oysterun.com";

function cleanEnv(extra = {}) {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_"))),
    ...extra,
  };
}

function tempRoot(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("config ignores retired connection_mode / Direct URL keys and keeps stored values for rollback", async (t) => {
  const root = tempRoot(t, "p296-config-");
  const configDir = join(root, "host");
  const previous = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  t.after(() => {
    if (previous === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previous;
  });
  const config = await import("./config.mjs");
  assert.deepEqual([...config.RETIRED_HOST_ADDRESS_CONFIG_KEYS], ["connection_mode", "direct_host_url", "public_base_url"]);
  const path = config.getConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({
    port: 49296,
    connection_mode: "direct",
    direct_host_url: "http://192.168.1.20:49296",
    public_base_url: "http://192.168.1.20:49296",
    managed_endpoint: formalUrl,
  }));
  const read = config.readConfig();
  for (const key of config.RETIRED_HOST_ADDRESS_CONFIG_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(read, key), false, key);
  }
  assert.equal(read.managed_endpoint, formalUrl);
  config.writeConfig({ display_name: "p296-host" });
  // Kept unchanged in storage so a rolled-back older package reads its own setting.
  const saved = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(saved.connection_mode, "direct");
  assert.equal(saved.direct_host_url, "http://192.168.1.20:49296");
  assert.equal(saved.public_base_url, "http://192.168.1.20:49296");
  for (const key of config.RETIRED_HOST_ADDRESS_CONFIG_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(config.readConfig(), key), false, `read ${key}`);
  }
  assert.equal(saved.managed_endpoint, formalUrl);
  assert.equal(saved.display_name, "p296-host");
});

test("CLI default target is the formal Host URL and a saved token never follows another address", async (t) => {
  const root = tempRoot(t, "p296-cli-");
  const configDir = join(root, "host");
  const previous = process.env.OYSTERUN_CONFIG_DIR;
  process.env.OYSTERUN_CONFIG_DIR = configDir;
  t.after(() => {
    if (previous === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
    else process.env.OYSTERUN_CONFIG_DIR = previous;
  });
  const { getConfigPath } = await import("./config.mjs");
  const cli = await import("./cli/product-cli.mjs");
  mkdirSync(dirname(getConfigPath()), { recursive: true });
  writeFileSync(getConfigPath(), JSON.stringify({
    port: 49296,
    connection_mode: "direct",
    direct_host_url: "http://192.168.1.20:49296",
    managed_endpoint: `${formalUrl}/`,
  }));
  const profilePath = join(root, "cli-profiles.json");
  const env = cleanEnv({ OYSTERUN_CLI_PROFILE_PATH: profilePath });

  // P698/P702: the configured Host is selected by its formal URL; the route
  // (local listener or Tunnel) is chosen when the command runs.
  assert.equal(cli.resolveTarget({ options: {}, env }).origin, formalUrl);

  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ token: "fixture-session-token", ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  // Password-only login: no username input; the fixed internal account name is
  // sent so an older Host still accepts the request.
  const login = await cli.dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "auth", action: "login", rest: [],
    options: { password: "fixture-password" }, env, fetchFn,
  });
  assert.equal(login.origin, formalUrl);
  assert.equal(calls[0].url, `${formalUrl}/auth/login`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { username: "admin", password: "fixture-password" });
  await assert.rejects(
    cli.dispatchProductCommand({ transport: FETCH_ROUTE, module: "auth", action: "login", rest: [], options: { username: "admin" }, env, fetchFn }),
    /requires --password or --bootstrap-token/
  );

  // Same Host: its own saved login is used.
  calls.length = 0;
  const status = (options, extraEnv = {}) => cli.dispatchProductCommand({ transport: FETCH_ROUTE,
    module: "auth", action: "status", rest: [], options, env: { ...env, ...extraEnv }, fetchFn });
  await status({});
  assert.equal(calls[0].url, `${formalUrl}/auth/status`);
  assert.equal(calls[0].init.headers.Authorization, "Bearer fixture-session-token");

  // P702: a LAN address is not a Host target, and another Host never receives
  // this Host's saved login.
  calls.length = 0;
  await assert.rejects(status({ host: "http://192.168.1.20:49296" }), /single HTTPS Host origin or an exact local listener/);
  await assert.rejects(status({ host: "https://h-other.tunnel.oysterun.com" }),
    /Dashboard token or scoped runtime capability token is required/);
  assert.equal(calls.length, 0, "no request carries another Host's credential");
  // An explicit --token is the caller's own choice and is still honoured.
  calls.length = 0;
  await status({ host: "http://127.0.0.1:49296", token: "explicit" });
  assert.equal(calls[0].init.headers.Authorization, "Bearer explicit");
});

test("setup refuses retired --local / Direct / username flags before any effect", (t) => {
  const root = tempRoot(t, "p296-setup-");
  const configDir = join(root, "host");
  for (const flag of ["--local", "--enable-cloud-direct", "--direct-host-url", "--public-base-url", "--ngrok-domain", "--dashboard-user"]) {
    const result = spawnSync(process.execPath, [join(here, "setup.mjs"), flag, "value"], {
      cwd: repoRoot, encoding: "utf8", timeout: 30_000,
      env: cleanEnv({ HOME: root, OYSTERUN_CONFIG_DIR: configDir }),
    });
    assert.notEqual(result.status, 0, flag);
    assert.match(`${result.stdout}${result.stderr}`, new RegExp(`${flag} was removed`), flag);
    assert.equal(existsSync(configDir), false, `${flag} must not create Host state`);
  }
  const cli = spawnSync(process.execPath, [join(repoRoot, "bin/oysterun.mjs"), "setup", "--local"], {
    cwd: repoRoot, encoding: "utf8", timeout: 30_000,
    env: cleanEnv({ HOME: root, OYSTERUN_CONFIG_DIR: configDir }),
  });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /setup --local was removed/);
  assert.equal(existsSync(configDir), false);
});

test("Host source has no connection-mode branch for auth, reporting, QR or redirects", () => {
  const server = readFileSync(join(here, "server.mjs"), "utf8");
  assert.doesNotMatch(server, /\bCONNECTION_MODE\b|\bDIRECT_HOST_URL\b/);
  assert.doesNotMatch(server, /connection_mode\s*[!=]==/);
  assert.match(server, /code: "host_direct_url_retired"/);
  assert.match(server, /const redirectUrl = null;/);
  // Login verifies only the Host password; a username from an old client is ignored.
  const loginStart = server.indexOf('path === "/auth/login"');
  assert.ok(loginStart > 0);
  assert.doesNotMatch(server.slice(loginStart, loginStart + 4000), /body\.username\s*!==|username !== /);
});

test("continuity observation carries retired fields only from an old retained receipt", async () => {
  const { carryRetiredContinuityHostFields, qualifyContinuityHost } = await import("./lifecycle-continuity.mjs");
  const live = { device_id: "d", config_dir: "/c", browser_root: "/b", host_folder: "/c", port: 49296, stack: "s",
    managed_endpoint: formalUrl, version: "2", runtime_identity_digest: "r", node_version: "v22.1.0", pid: 2,
    service_definition_sha256: "def" };
  const oldReceiptHost = { ...live, version: "1", pid: 1, connection_mode: "direct", direct_host_url: "http://192.168.1.20:49296" };
  const carried = carryRetiredContinuityHostFields({ ...live }, oldReceiptHost);
  assert.equal(carried.connection_mode, "direct");
  assert.equal(carried.direct_host_url, "http://192.168.1.20:49296");
  // A receipt taken by a P296 Host has neither field and none is invented.
  const fresh = carryRetiredContinuityHostFields({ ...live }, { ...live });
  assert.equal("connection_mode" in fresh || "direct_host_url" in fresh, false);
  assert.equal(carryRetiredContinuityHostFields({ ...live }, undefined).managed_endpoint, formalUrl);
  // Live identity is still compared.
  const contract = { version: "2", runtimeIdentityDigest: "r", definitionDigest: "def" };
  assert.equal(qualifyContinuityHost(oldReceiptHost, carried, contract).passed, true);
  assert.throws(() => qualifyContinuityHost(oldReceiptHost, { ...carried, port: 49297 }, contract), /port changed/);
});
