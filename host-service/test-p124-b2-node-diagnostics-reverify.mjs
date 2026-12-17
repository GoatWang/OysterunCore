// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildNodeNpmChildEnvironment,
  resolveNodeNpmRuntimeIdentity,
  verifyPersistedNodeNpmRuntimeIdentity,
  verifyPersistedNodeNpmRuntimeIdentityAuthoritatively,
  writeNodeNpmRuntimeIdentity,
} from "./node-npm-runtime-identity.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const readRoot = (path) => readFileSync(join(root, path), "utf8");

function sliceBetween(source, startNeedle, endNeedle) {
  const start = source.indexOf(startNeedle);
  const end = source.indexOf(endNeedle, start + startNeedle.length);
  assert.ok(start >= 0, `missing start marker ${startNeedle}`);
  assert.ok(end > start, `missing end marker ${endNeedle}`);
  return source.slice(start, end);
}

function materializeRuntime(rootDir, name, { nodeVersion, nodeAbi, npmVersion }) {
  const runtimeRoot = join(rootDir, name);
  const nodeBin = join(runtimeRoot, "bin", "node");
  const npmCli = join(runtimeRoot, "lib", "node_modules", "npm", "bin", "npm-cli.js");
  mkdirSync(dirname(nodeBin), { recursive: true });
  mkdirSync(dirname(npmCli), { recursive: true });
  writeFileSync(nodeBin, `${name}\n`, "utf8");
  writeFileSync(npmCli, `${name} npm\n`, "utf8");
  return {
    nodeBin,
    npmCli,
    nodeVersion,
    nodeAbi,
    npmVersion,
  };
}

function fakeRuntimeProbe(runtimes) {
  const byNode = new Map(runtimes.map((entry) => [entry.nodeBin, entry]));
  const byNpm = new Map(runtimes.map((entry) => [entry.npmCli, entry]));
  return (command, args) => {
    const runtime = byNode.get(command);
    if (!runtime) {
      return { status: 127, stdout: "", stderr: `unknown node ${command}` };
    }
    if (args[0] === "-e") {
      return {
        status: 0,
        stdout: JSON.stringify({
          exec_path: runtime.nodeBin,
          exec_realpath: realpathSync(runtime.nodeBin),
          version: runtime.nodeVersion,
          abi: runtime.nodeAbi,
          platform: process.platform,
          architecture: process.arch,
        }),
        stderr: "",
      };
    }
    const npmRuntime = byNpm.get(args[0]);
    if (!npmRuntime || args[1] !== "--version") {
      return { status: 91, stdout: "", stderr: `unknown npm probe ${args.join(" ")}` };
    }
    return { status: 0, stdout: `${npmRuntime.npmVersion}\n`, stderr: "" };
  };
}

const runtimeRoot = mkdtempSync(join(tmpdir(), "oysterun-p124-b2-runtime-"));
try {
  const serviceNode22 = materializeRuntime(runtimeRoot, "service-node22", {
    nodeVersion: "v22.19.0",
    nodeAbi: "127",
    npmVersion: "10.9.3",
  });
  const callerNode25 = materializeRuntime(runtimeRoot, "caller-node25", {
    nodeVersion: "v25.0.0",
    nodeAbi: "141",
    npmVersion: "11.6.2",
  });
  const spawnSyncFn = fakeRuntimeProbe([serviceNode22, callerNode25]);
  const configDir = join(runtimeRoot, "stack", "host");
  const identity = resolveNodeNpmRuntimeIdentity({
    nodeBin: serviceNode22.nodeBin,
    env: {
      ...process.env,
      PATH: `${dirname(callerNode25.nodeBin)}:${dirname(serviceNode22.nodeBin)}`,
    },
    spawnSyncFn,
  });
  assert.equal(identity.node_version, "v22.19.0");
  assert.equal(identity.node_abi, "127");
  assert.equal(identity.npm_cli_path, serviceNode22.npmCli);
  writeNodeNpmRuntimeIdentity(configDir, identity);

  const authoritative = verifyPersistedNodeNpmRuntimeIdentityAuthoritatively({
    configDir,
    env: {
      ...process.env,
      PATH: `${dirname(callerNode25.nodeBin)}:${dirname(serviceNode22.nodeBin)}`,
    },
    spawnSyncFn,
  });
  assert.equal(authoritative.node_version, "v22.19.0");
  assert.equal(authoritative.node_abi, "127");

  assert.throws(
    () =>
      verifyPersistedNodeNpmRuntimeIdentity({
        configDir,
        nodeBin: callerNode25.nodeBin,
        npmCli: callerNode25.npmCli,
        spawnSyncFn,
      }),
    (error) =>
      error.code === "OYSTERUN_RUNTIME_IDENTITY_MISMATCH" &&
      ["node_path", "node_realpath", "node_version", "node_abi"].includes(error.field)
  );

  const childEnv = buildNodeNpmChildEnvironment(identity, {
    PATH: dirname(callerNode25.nodeBin),
  });
  assert.equal(childEnv.PATH.split(":")[0], dirname(serviceNode22.nodeBin));
  assert.equal(childEnv.OYSTERUN_NODE_BIN, serviceNode22.nodeBin);
  assert.equal(childEnv.OYSTERUN_NPM_CLI, serviceNode22.npmCli);
} finally {
  rmSync(runtimeRoot, { recursive: true, force: true });
}

const hostPreferencesSurface = readRoot(
  "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"
);
assert.match(hostPreferencesSurface, /<summary>[\s\S]*?Connection Diagnostics[\s\S]*?<\/summary>/);
assert.match(hostPreferencesSurface, /managed_tunnel_status/);
assert.match(hostPreferencesSurface, /managed_tunnel_status_detail/);
assert.match(hostPreferencesSurface, /managed_endpoint/);
assert.match(hostPreferencesSurface, /schema: 'oysterun\.connectivity\.debug_info\.v1'/);
assert.match(hostPreferencesSurface, /Copy Debug Info/);

const serverSource = readRoot("host-service/server.mjs");
const connectivityRoute = sliceBetween(
  serverSource,
  'if (path.startsWith("/connectivity/webrtc/"))',
  '// ── Shared local/dashboard Host lifecycle transaction control ──'
);
assert.match(connectivityRoute, /managed_webrtc_owner_auth_required/);
assert.match(connectivityRoute, /managed_webrtc_origin_rejected/);
assert.match(connectivityRoute, /managed_webrtc_not_enabled/);
assert.match(connectivityRoute, /managed_webrtc_method_not_allowed/);
assert.match(connectivityRoute, /managed_webrtc_invalid_request/);
assert.match(connectivityRoute, /path === "\/connectivity\/webrtc\/status"/);
assert.match(connectivityRoute, /managedWebRtcSignalingService\.status\(browserReferenceHash\)/);

console.log("P124 B2 Node/runtime and Connection Diagnostics contracts passed.");
