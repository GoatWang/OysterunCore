// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const configModule = new URL("./config.mjs", import.meta.url).href;
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "p262-config-port-")));
  const configDir = join(root, "config");
  mkdirSync(join(configDir, "run"), { recursive: true });
  return { root, configDir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function run(f, action, matrixPath = join(f.configDir, "matrix", "homeserver.db")) {
  return spawnSync(process.execPath, ["--input-type=module", "-e",
    `const {readConfig,writeConfig}=await import(${JSON.stringify(configModule)});${action}`], {
    env: { ...process.env, HOME: f.root, OYSTERUN_CONFIG_DIR: f.configDir, OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: matrixPath }, encoding: "utf8",
  });
}
function raw(f, value) { writeFileSync(join(f.configDir, "config.json"), JSON.stringify(value)); }
function snapshot(f) {
  return ["config.json", "config.debug.json", "cloud_identity.json"].map(name => {
    const path = join(f.configDir, name);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  });
}

test("missing existing port refuses read and omitted-port writes before all side effects", () => {
  const f = fixture();
  try {
    raw(f, { host_id: "legacy-retained", unrelated_setting: "preserve" });
    writeFileSync(join(f.configDir, "config.debug.json"), "{}\n");
    writeFileSync(join(f.configDir, "cloud_identity.json"), "{}\n");
    const before = snapshot(f);
    for (const action of ["readConfig()", 'writeConfig({debug_show_capability_ui:true,host_id:"changed"})']) {
      const result = run(f, action);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no bound runtime port/);
      assert.deepEqual(snapshot(f), before);
    }
    writeFileSync(join(f.configDir, "run", "host-runtime.json"), "null");
    assert.match(run(f, "readConfig()").stderr, /Invalid Host config or runtime object/);
    assert.deepEqual(snapshot(f), before);
  } finally { f.cleanup(); }
});

test("invalid explicit port refuses config/debug/identity writes; valid explicit repair and fresh default work", () => {
  const f = fixture();
  try {
    assert.equal(run(f, "console.log(readConfig().port)").stdout.trim(), "8802");
    raw(f, {});
    const before = snapshot(f);
    for (const port of [null, 65536, "49122oops"]) {
      const result = run(f, `writeConfig({port:${JSON.stringify(port)},debug_show_capability_ui:true,host_id:"changed"})`);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Invalid Host config port/);
      assert.deepEqual(snapshot(f), before);
    }
    const repaired = run(f, "console.log(writeConfig({port:49122}).port)");
    assert.equal(repaired.status, 0, repaired.stderr);
    assert.equal(repaired.stdout.trim(), "49122");
  } finally { f.cleanup(); }
});

test("missing config with retained runtime or PID file cannot create defaults or side files", () => {
  const f = fixture();
  try {
    const runtimePath = join(f.configDir, "run", "host-runtime.json");
    writeFileSync(runtimePath, JSON.stringify({ port: 49122, config_dir: f.configDir }));
    for (const action of ["readConfig()", 'writeConfig({debug_show_capability_ui:true,host_id:"changed"})', 'writeConfig({port:49122,debug_show_capability_ui:true,host_id:"changed"})']) {
      assert.match(run(f, action).stderr, /runtime has no configuration/);
      assert.deepEqual(snapshot(f), [null, null, null]);
    }
    rmSync(runtimePath);
    writeFileSync(join(f.configDir, "run", "oysterun-host.pid"), "262");
    for (const action of ["readConfig()", 'writeConfig({port:49122,debug_show_capability_ui:true,host_id:"changed"})']) {
      assert.match(run(f, action).stderr, /service has no config/);
      assert.deepEqual(snapshot(f), [null, null, null]);
    }
  } finally { f.cleanup(); }
});

test("retained Cloud or canonical database state without config is not fresh", () => {
  const f = fixture();
  try {
    for (const name of ["cloud_identity.json", "oysterun.sqlite-wal", "matrix/homeserver.sqlite", "matrix/homeserver.db"]) {
      const path = join(f.configDir, name);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, "{}\n");
      const before = snapshot(f);
      for (const action of ["readConfig()", 'writeConfig({port:49122,debug_show_capability_ui:true,host_id:"changed"})']) {
        for (const override of [join(f.configDir, "matrix", "homeserver.db"), join(f.root, "unrelated-empty", "custom.json")]) {
          assert.match(run(f, action, override).stderr, /service has no config/);
          assert.deepEqual(snapshot(f), before);
        }
        assert.equal(readFileSync(path, "utf8"), "{}\n");
      }
      rmSync(path);
    }
  } finally { f.cleanup(); }
});

test("invalid stored port refuses passive backfill and identity migration", () => {
  const f = fixture();
  try {
    raw(f, { port: null, host_id: "retained-legacy" });
    const before = snapshot(f);
    assert.match(run(f, "readConfig()").stderr, /Invalid Host config port/);
    assert.deepEqual(snapshot(f), before);
    writeFileSync(join(f.configDir, "run", "host-runtime.json"), '{"private_metadata_marker":');
    const malformed = run(f, "readConfig()");
    assert.match(malformed.stderr, /Invalid Host config port/);
    assert.doesNotMatch(malformed.stderr, /private_metadata_marker/);
    assert.deepEqual(snapshot(f), before);
    assert.equal(readFileSync(join(f.configDir, "run", "host-runtime.json"), "utf8"), '{"private_metadata_marker":');
  } finally { f.cleanup(); }
});

test("only the exact running Host can retain its live port in memory when desired port is invalid", () => {
  const f = fixture();
  const hostDir = fileURLToPath(new URL(".", import.meta.url));
  const packageRoot = realpathSync(join(hostDir, ".."));
  const script = join(f.root, "server.mjs");
  try {
    raw(f, { port: null, host_id: "retained-legacy", unrelated_setting: "preserve" });
    writeFileSync(join(f.configDir, "config.debug.json"), "{}\n");
    writeFileSync(join(f.configDir, "cloud_identity.json"), "{}\n");
    // Real self-owned OS process with the loaded package's actual Host cwd.
    // This starts no Oysterun Host, service, listener, or provider.
    writeFileSync(script, `
      import fs from 'node:fs';import assert from 'node:assert/strict';
      const cfg=${JSON.stringify(f.configDir)},hostDir=${JSON.stringify(realpathSync(hostDir))};
      const {readConfig,writeConfig}=await import(${JSON.stringify(configModule)});
      const base={pid:process.pid,port:49122,config_dir:cfg,repo_root:${JSON.stringify(packageRoot)},host_dir:hostDir,stack_name:'production',launch_label:'com.oysterun.host'};
      const runtimePath=cfg+'/run/host-runtime.json';
      const snapshot=()=>['config.json','config.debug.json','cloud_identity.json','run/host-runtime.json'].map(n=>fs.readFileSync(cfg+'/'+n,'utf8'));
      for(const port of [null,65536]){
        fs.writeFileSync(cfg+'/config.json',JSON.stringify({port,host_id:'retained-legacy',unrelated_setting:'preserve'}));
        fs.writeFileSync(runtimePath,JSON.stringify(base));const before=snapshot();
        assert.equal(readConfig().port,49122);assert.equal(readConfig().unrelated_setting,'preserve');assert.deepEqual(snapshot(),before);
        assert.throws(()=>writeConfig({debug_show_capability_ui:true,host_id:'changed'}),/Invalid Host config port/);assert.deepEqual(snapshot(),before);
        assert.throws(()=>writeConfig({port:null}),/Invalid Host config port/);assert.deepEqual(snapshot(),before);
        for(const change of [{pid:process.pid+1},{repo_root:${JSON.stringify(f.root)}},{host_dir:${JSON.stringify(f.root)}},{config_dir:${JSON.stringify(f.root)}},{stack_name:'staging'},{launch_label:'com.other.host'},{port:null}]){
          fs.writeFileSync(runtimePath,JSON.stringify({...base,...change}));const invalidBefore=snapshot();
          assert.throws(()=>readConfig());assert.deepEqual(snapshot(),invalidBefore);
        }
        fs.writeFileSync(runtimePath,JSON.stringify(base));process.chdir(${JSON.stringify(f.root)});const wrongCwd=snapshot();assert.throws(()=>readConfig());assert.deepEqual(snapshot(),wrongCwd);process.chdir(hostDir);
        fs.writeFileSync(runtimePath,'{"private_metadata_marker":');const malformedBefore=snapshot();
        assert.throws(()=>readConfig(),e=>{assert.match(e.message,/Invalid Host config port/);assert.doesNotMatch(e.message,/private_metadata_marker/);return true;});assert.deepEqual(snapshot(),malformedBefore);
      }
      fs.writeFileSync(runtimePath,JSON.stringify(base));assert.equal(writeConfig({port:49122}).port,49122);
      console.log('self_read_only_retained_port_and_external_boundaries_pass');
    `);
    const result = spawnSync(process.execPath, [script], {
      cwd: realpathSync(hostDir),
      env: { ...process.env, HOME: f.root, OYSTERUN_CONFIG_DIR: f.configDir, OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(f.configDir, "matrix", "homeserver.db") }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /self_read_only_retained_port_and_external_boundaries_pass/);
  } finally { f.cleanup(); }
});

test("real owned nondefault process resolves missing port for passive reads and omitted-port writes; stopped process refuses", async () => {
  const f = fixture();
  const hostDir = join(f.root, "host-service"); mkdirSync(hostDir);
  const script = join(hostDir, "server.mjs");
  // Real OS ownership fixture; no Host, listener, installer, or service is started.
  writeFileSync(script, 'console.log("ready");setInterval(()=>{},1000);');
  const child = spawn(process.execPath, [script], { cwd: hostDir, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await once(child.stdout, "data");
    writeFileSync(join(f.configDir, "run", "host-runtime.json"), JSON.stringify({
      pid: child.pid, port: 49122, config_dir: f.configDir,
      repo_root: f.root, host_dir: hostDir, stack_name: "production", launch_label: "com.oysterun.host",
    }));
    for (const action of ["readConfig()", "writeConfig({unrelated_setting:'updated'})"]) {
      raw(f, { unrelated_setting: "retained" });
      const result = run(f, `console.log(${action}.port)`);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "49122");
      assert.equal(JSON.parse(readFileSync(join(f.configDir, "config.json"))).port, 49122);
    }
    const exited = once(child, "exit"); child.kill("SIGTERM"); await exited;
    raw(f, {}); const before = snapshot(f);
    const result = run(f, 'writeConfig({debug_show_capability_ui:true,host_id:"changed"})');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /ESRCH/);
    assert.deepEqual(snapshot(f), before);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit"); child.kill("SIGTERM"); await exited;
    }
    f.cleanup();
  }
});

test("canonical developer sync supplies its explicit port before reading a legacy config", () => {
  const f = fixture();
  try {
    raw(f, { unrelated_setting: "retained", default_browse_path: f.root });
    const result = spawnSync(process.execPath, [new URL("../tool_scripts/sync_host_stack_config.mjs", import.meta.url).pathname], {
      env: { ...process.env, HOME: f.root, OYSTERUN_CONFIG_DIR: f.configDir, OYSTERUN_ROUTEC_MATRIX_STORAGE_PATH: join(f.configDir, "matrix", "homeserver.db"), OYSTERUN_PORT: "9902" }, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    const config = JSON.parse(readFileSync(join(f.configDir, "config.json")));
    assert.equal(config.port, 9902);
    assert.equal(config.unrelated_setting, "retained");
  } finally { f.cleanup(); }
});
