// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { hashDashboardPassword } from "./dashboard-password.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(new URL("../bin/oysterun.mjs", import.meta.url));
const fixtureEndpoint = "https://h-p262-fixture.tunnel.invalid";
const fixtureBackend = "https://cloud-p262.invalid";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p262-onboard-"));
  const configDir = join(root, "config");
  const browseRoot = join(root, "projects");
  const serviceScript = join(root, "service.sh");
  const callsPath = join(root, "calls.log");
  const operationPath = join(root, "operation.txt");
  const recoveryPath = join(root, "recovered.txt");
  const recoveryScript = join(root, "recover.mjs");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(browseRoot, { recursive: true });
  writeFileSync(
    join(configDir, "config.json"),
    `${JSON.stringify(
      {
        // P296: a pre-P296 config may still carry the retired Direct fields;
        // a registered Host is ready through its formal Tunnel URL.
        connection_mode: "direct",
        port: 49262,
        direct_host_url: "http://localhost:49262",
        managed_endpoint: fixtureEndpoint,
        backend_url: fixtureBackend,
        dashboard_user: "admin",
        dashboard_password_hash: hashDashboardPassword("p262-password"),
        default_browse_path: browseRoot,
        unrelated_setting: "preserve-me",
      },
      null,
      2
    )}\n`
  );
  writeFileSync(join(configDir, "cloud_identity.json"), JSON.stringify({device_id:"p262-fixture",host_id:"p262-fixture",device_token:"synthetic-p262-grant",host_credential:"synthetic-p262-grant",cloud_registration_state:"registered"}));
  const boundary = join(root, "cloud-boundary.mjs");
  writeFileSync(boundary, `global.fetch=async(url,options={})=>{if((options.method||'GET')!=='GET')throw Error('mutation forbidden');const u=new URL(url);if(u.origin===${JSON.stringify(fixtureBackend)}&&u.pathname==='/api/connectivity/host/route')return new Response(JSON.stringify({healthy:true,status:'healthy',managed_endpoint:${JSON.stringify(fixtureEndpoint)}}));if(u.origin===${JSON.stringify(fixtureEndpoint)}&&u.pathname==='/health')return new Response('{}');throw Error('external network forbidden');};`);
  writeFileSync(
    serviceScript,
    `#!/bin/sh
set -eu
[ -x "$OYSTERUN_NODE_BIN" ]
[ "$OYSTERUN_NODE_BIN" = "$OYSTERUN_BOOTSTRAP_NODE_BIN" ]
printf '%s\n' "$*" >> "$OYSTERUN_P262_CALLS"
case "\${1:-}" in
  status)
    if [ "\${OYSTERUN_P262_STOPPED_NO_IDENTITY:-}" = 1 ] && [ ! -f "$OYSTERUN_P262_OPERATION" ]; then
      printf '%s\n' 'stack=production' 'loaded=no' 'pid=-' 'health=no' 'url=http://localhost:49262'
    elif [ "\${OYSTERUN_P262_UNMANAGED_HEALTHY:-}" = 1 ] && [ ! -f "$OYSTERUN_P262_OPERATION" ]; then
      printf '%s\n' 'stack=production' 'loaded=no' 'pid=-' 'health=yes' 'url=http://localhost:49262'
    else
      printf '%s\n' 'stack=production' 'loaded=yes' 'pid=262' 'health=yes' 'url=http://localhost:49262'
    fi
    ;;
  install)
    if [ "\${OYSTERUN_P262_UNAUTHENTICATED_HEALTHY:-}" = 1 ]; then
      printf '%s\n' 'refusing occupied port' >&2
      exit 92
    fi
    printf '%s\n' 'installed' > "$OYSTERUN_P262_OPERATION"
    ;;
  start)
    printf '%s\n' 'started' > "$OYSTERUN_P262_OPERATION"
    ;;
  restart)
    printf '%s\n' 'p262-restart' > "$OYSTERUN_P262_OPERATION"
    printf '%s\n' '{"status":"restart_scheduled","operation_id":"p262-restart"}'
    ;;
  update)
    printf '%s\n' 'p262-update' > "$OYSTERUN_P262_OPERATION"
    printf '%s\n' '{"status":"update_scheduled","operation_id":"p262-update"}'
    ;;
  lifecycle-status)
    case "\${OYSTERUN_P262_LIFECYCLE_RESPONSE:-}" in
      unsupported) exit 77 ;;
      null) printf '%s\n' 'null'; exit 0 ;;
      active) printf '%s\n' '{"status":"restart_status","operation_id":"p262-active","running":true,"blocking":true,"next_safe_action":"wait_for_completion"}'; exit 0 ;;
      terminal) printf '%s\n' '{"status":"restart_complete","operation_id":"p262-terminal","running":false,"blocking":false}'; exit 0 ;;
    esac
    if [ "\${OYSTERUN_P262_UNAUTHENTICATED_HEALTHY:-}" = 1 ] && [ ! -f "$OYSTERUN_P262_OPERATION" ]; then
      exit 77
    fi
    if [ "\${OYSTERUN_P262_RETAINED_RECOVERY:-}" = 1 ] && [ ! -f "$OYSTERUN_P262_RECOVERY" ]; then
      printf '%s\n' '{"status":"update_status","operation_status":"update_recovery_required","operation_id":"p262-retained","running":false,"blocking":true,"next_safe_action":"restore_and_restart"}'
      exit 0
    fi
    if [ ! -f "$OYSTERUN_P262_OPERATION" ]; then
      printf '%s\n' '{"status":"idle","operation_id":null,"running":false,"blocking":false}'
      exit 0
    fi
    operation_id="$(cat "$OYSTERUN_P262_OPERATION")"
    case "$operation_id" in
      p262-update) printf '%s\n' '{"status":"update_complete","operation_id":"p262-update","running":false,"blocking":false}' ;;
      *) printf '%s\n' '{"status":"restart_complete","operation_id":"p262-restart","running":false,"blocking":false}' ;;
    esac
    ;;
  *)
    printf 'unexpected command: %s\n' "$*" >&2
    exit 91
    ;;
esac
`,
    "utf8"
  );
  chmodSync(serviceScript, 0o755);
  writeFileSync(
    recoveryScript,
    `import { appendFileSync, writeFileSync } from "node:fs";
appendFileSync(process.env.OYSTERUN_P262_CALLS, "staged-recovery\\n");
writeFileSync(process.env.OYSTERUN_P262_RECOVERY, "recovered\\n");
`,
    "utf8"
  );
  return {
    root,
    boundary,
    configDir,
    browseRoot,
    serviceScript,
    callsPath,
    operationPath,
    recoveryPath,
    recoveryScript,
  };
}

function runOnboard(state, args = [], extraEnv = {}) {
  return execFileSync(process.execPath, [cliPath, "onboard", ...args], {
    cwd: repoRoot,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("OYSTERUN_") && !key.startsWith("P262_") && !key.startsWith("MATRIX_") && !key.startsWith("SYNAPSE_") && !["NODE_ENV","NODE_OPTIONS"].includes(key))),
      HOME: state.root,
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(state.configDir, "matrix", "homeserver.db"),
      OYSTERUN_CONFIG_DIR: state.configDir,
      OYSTERUN_ONBOARD_RELEASE_SERVICE_SCRIPT: state.serviceScript,
      OYSTERUN_P262_CALLS: state.callsPath,
      OYSTERUN_P262_OPERATION: state.operationPath,
      OYSTERUN_P262_RECOVERY: state.recoveryPath,
      OYSTERUN_ONBOARD_STAGED_RECOVERY_SCRIPT: state.recoveryScript,
      OYSTERUN_ONBOARD_POLL_MS: "1",
      NODE_OPTIONS: `--import=${state.boundary}`,
      OYSTERUN_BACKEND_URL: fixtureBackend,
      ...extraEnv,
    },
    encoding: "utf8",
  });
}

test("P262 complete existing Host is a no-prompt verified no-op", () => {
  const state = fixture();
  try {
    const output = runOnboard(state);
    assert.match(output, /Existing Oysterun Host found/);
    assert.match(output, /Oysterun is ready/);
    assert.ok(output.includes(`Host URL: ${fixtureEndpoint}`));
    assert.doesNotMatch(output, /Direct Host:|localhost:49262/);
    assert.match(output, /identity and settings were preserved/);
    assert.doesNotMatch(output, /\?/);
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "status",
      "lifecycle-status",
      "status",
    ]);
    const config = JSON.parse(
      readFileSync(join(state.configDir, "config.json"), "utf8")
    );
    assert.equal(config.unrelated_setting, "preserve-me");
    assert.equal(config.oysterun_update_channel, "latest");
    assert.equal(config.managed_endpoint, fixtureEndpoint);
    // P296: retired values are ignored but kept in storage for rollback.
    assert.equal(config.connection_mode, "direct");
    assert.equal(config.direct_host_url, "http://localhost:49262");
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("P262 interrupted first install resumes with service install, not start", () => {
  const state = fixture();
  try {
    const output = runOnboard(state, [], {
      OYSTERUN_P262_STOPPED_NO_IDENTITY: "1",
    });
    assert.match(output, /Starting the Oysterun Host service/);
    assert.match(output, /Oysterun is ready/);
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "status",
      "install",
      "status",
    ]);
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("P262 changed package uses authenticated restore lifecycle and awaits terminal result", () => {
  const state = fixture();
  try {
    const output = runOnboard(state, ["--package-changed"]);
    assert.match(output, /restore-aware Host lifecycle/);
    assert.match(output, /p262-restart/);
    assert.match(output, /Oysterun is ready/);
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "status",
      "lifecycle-status",
      "restart --restore-sessions",
      "lifecycle-status",
      "status",
    ]);
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("P262 authenticated legacy Host is adopted instead of starting a second listener", () => {
  const state = fixture();
  try {
    const output = runOnboard(state, ["--package-changed"], {
      OYSTERUN_P262_UNMANAGED_HEALTHY: "1",
    });
    assert.match(output, /restore-aware Host lifecycle/);
    assert.match(output, /p262-restart/);
    assert.match(output, /Oysterun is ready/);
    assert.doesNotMatch(output, /Starting the Oysterun Host service/);
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "lifecycle-status",
      "status",
      "lifecycle-status",
      "lifecycle-status",
      "restart --restore-sessions",
      "lifecycle-status",
      "status",
    ]);
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("P262 does not adopt an unauthenticated healthy listener", () => {
  const state = fixture();
  try {
    assert.throws(
      () =>
        runOnboard(state, ["--package-changed"], {
          OYSTERUN_P262_UNMANAGED_HEALTHY: "1",
          OYSTERUN_P262_UNAUTHENTICATED_HEALTHY: "1",
        }),
      /command failed \(92\)/
    );
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "lifecycle-status",
      "status",
      "lifecycle-status",
      "install",
    ]);
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("P262 existing version change delegates package mutation to the product updater", () => {
  const state = fixture();
  try {
    const output = runOnboard(state, [
      "--update-required",
      "--channel",
      "beta",
    ]);
    assert.match(output, /Updating through the beta restore-aware Host lifecycle/);
    assert.match(output, /p262-update/);
    assert.match(output, /Oysterun is ready/);
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "status",
      "lifecycle-status",
      "update --channel beta",
      "lifecycle-status",
      "status",
    ]);
    const config = JSON.parse(
      readFileSync(join(state.configDir, "config.json"), "utf8")
    );
    assert.equal(config.oysterun_update_channel, "beta");
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

test("P262 installer restores an eligible retained lifecycle before starting the requested update", () => {
  const state = fixture();
  try {
    const output = runOnboard(
      state,
      ["--update-required", "--channel", "beta"],
      { OYSTERUN_P262_RETAINED_RECOVERY: "1" }
    );
    assert.match(output, /Restoring the retained last working Host/);
    assert.match(output, /Updating through the beta restore-aware Host lifecycle/);
    assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
      "status",
      "status",
      "lifecycle-status",
      "staged-recovery",
      "status",
      "status",
      "lifecycle-status",
      "update --channel beta",
      "lifecycle-status",
      "status",
    ]);
  } finally {
    rmSync(state.root, { recursive: true, force: true });
  }
});

for (const recovery of [false, true]) {
  test(`P262 ordinary onboarding refuses a ${recovery ? "recovery" : "running"} blocker without readiness or config writes`, () => {
    const state = fixture();
    try {
      const protectedPaths = ["config.json", "config.dev.json", "config.debug.json", "cloud_identity.json"];
      for (const name of protectedPaths.slice(1, 3)) writeFileSync(join(state.configDir, name), "{}\n");
      const original = protectedPaths.map(name => readFileSync(join(state.configDir, name)));
      assert.throws(() => runOnboard(state, [], recovery
        ? { OYSTERUN_P262_RETAINED_RECOVERY: "1" }
        : { OYSTERUN_P262_LIFECYCLE_RESPONSE: "active" }), error => {
        assert.equal(error.status, 1);
        assert.match(String(error.stderr), /lifecycle transaction is still blocking onboarding/);
        assert.match(String(error.stderr), /oysterun service:lifecycle-status/);
        assert.match(String(error.stderr), /reported safe next action/);
        assert.doesNotMatch(String(error.stdout), /Oysterun is ready/);
        return true;
      });
      protectedPaths.forEach((name, index) => assert.deepEqual(readFileSync(join(state.configDir, name)), original[index]));
      assert.equal(existsSync(state.operationPath), false);
      assert.equal(existsSync(state.recoveryPath), false);
      assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), ["status", "status", "lifecycle-status"]);
    } finally { rmSync(state.root, { recursive: true, force: true }); }
  });
}

for (const response of ["terminal", "unsupported", "null"]) {
  test(`P262 ordinary onboarding preserves ${response} lifecycle compatibility`, () => {
    const state = fixture();
    try {
      assert.match(runOnboard(state, [], { OYSTERUN_P262_LIFECYCLE_RESPONSE: response }), /Oysterun is ready/);
      assert.equal(existsSync(state.operationPath), false);
      assert.equal(existsSync(state.recoveryPath), false);
      assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), ["status", "status", "lifecycle-status", "status"]);
    } finally { rmSync(state.root, { recursive: true, force: true }); }
  });
}

for (const changed of [false, true]) {
  test(`P262 stopped Host with persisted identity ${changed ? "re-renders a replaced package" : "starts an unchanged package"}`, () => {
    const state = fixture();
    try {
      writeFileSync(join(state.configDir, "node-npm-runtime-identity.json"), "{}\n");
      const output = runOnboard(state, changed ? ["--package-changed"] : [], {
        OYSTERUN_P262_STOPPED_NO_IDENTITY: "1",
      });
      assert.match(output, /Oysterun is ready/);
      assert.deepEqual(readFileSync(state.callsPath, "utf8").trim().split("\n"), [
        "status", "status", changed ? "install" : "start", "status",
      ]);
    } finally { rmSync(state.root, { recursive: true, force: true }); }
  });
}


test("P262 registered Managed summary keeps its Managed label and selected endpoint", () => {
  const state = fixture();
  try {
    const configPath = join(state.configDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const endpoint = "https://h-label-fixture.tunnel.invalid";
    writeFileSync(configPath, JSON.stringify({...config, connection_mode:"cloud", managed_endpoint:endpoint, backend_url:"https://cloud-label.invalid"}));
    writeFileSync(join(state.configDir,"cloud_identity.json"), JSON.stringify({device_id:"label-fixture",host_id:"label-fixture",device_token:"synthetic-label-grant",host_credential:"synthetic-label-grant",cloud_registration_state:"registered"}));
    const boundary = join(state.root,"cloud-boundary.mjs");
    writeFileSync(boundary, `global.fetch=async(url,options={})=>{if((options.method||'GET')!=='GET')throw Error('mutation forbidden');const u=new URL(url);if(u.origin==='https://cloud-label.invalid'&&u.pathname==='/api/connectivity/host/route')return new Response(JSON.stringify({healthy:true,status:'healthy',managed_endpoint:${JSON.stringify(endpoint)}}));if(u.origin===${JSON.stringify(endpoint)}&&u.pathname==='/health')return new Response('{}');throw Error('external network forbidden');};`);
    const output = runOnboard(state, [], {NODE_OPTIONS:`--import=${boundary}`,OYSTERUN_BACKEND_URL:"https://cloud-label.invalid"});
    assert.match(output, /Oysterun is ready/);
    assert.ok(output.includes(`Host URL: ${endpoint}`));
    assert.doesNotMatch(output, /Direct Host:/);
  } finally { rmSync(state.root, {recursive:true,force:true}); }
});
