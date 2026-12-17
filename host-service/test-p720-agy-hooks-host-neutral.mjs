// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  AGY_HOOK_SCRIPT_PATH,
  OYSTERUN_AGY_HOOK_EVENTS,
  OYSTERUN_AGY_HOOK_SPOOL_ENV,
  agyHooksPath,
  buildOysterunAgyHookGroup,
  installOysterunAgyHooks,
} from "./agy-background-work.mjs";

// The variables the Host sets on the agy it starts (AgyAcpSession.setUpHooks).
const OYSTERUN_AGY_HOOK_NODE_ENV = "OYSTERUN_AGY_HOOK_NODE";
const OYSTERUN_AGY_HOOK_SCRIPT_ENV = "OYSTERUN_AGY_HOOK_SCRIPT";

// P720: two Hosts on one computer share ~/.gemini/config/hooks.json. Installing
// from either Host leaves the file unchanged, and every agy runs the hook of
// the Host that started it, even after the other Host's install is deleted.

const root = mkdtempSync(join(tmpdir(), "oysterun-p720-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

// A stand-in Host install whose hook records which Host ran it.
function hostInstall(name, folder = `host-${name}-install`) {
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "agy-hook.mjs");
  const marker = join(root, `ran-${name}.log`);
  writeFileSync(script, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(marker)}, process.argv[2] + "\\n");\nprocess.stdout.write("{}\\n");\n`);
  return {
    dir, script, marker,
    env: { [OYSTERUN_AGY_HOOK_NODE_ENV]: process.execPath, [OYSTERUN_AGY_HOOK_SCRIPT_ENV]: script },
    // What this install writes into hooks.json. The arguments name this install's
    // paths (the pre-P720 API baked them into the command); the group must not depend on them.
    group: () => buildOysterunAgyHookGroup({ nodePath: process.execPath, scriptPath: script }),
  };
}

// agy runs every hook command through a shell with its own environment.
function runAsAgy(command, extraEnv) {
  const env = { ...process.env };
  for (const key of [OYSTERUN_AGY_HOOK_NODE_ENV, OYSTERUN_AGY_HOOK_SCRIPT_ENV, OYSTERUN_AGY_HOOK_SPOOL_ENV]) delete env[key];
  return spawnSync("/bin/sh", ["-c", command], {
    input: JSON.stringify({ conversationId: "p720", fullyIdle: true }),
    env: { ...env, ...extraEnv },
    encoding: "utf8",
    timeout: 10_000,
  });
}
const commandsOf = (group) => OYSTERUN_AGY_HOOK_EVENTS.map((event) => {
  const entry = group[event][0];
  return [event, (entry.hooks ? entry.hooks[0] : entry).command];
});
const ran = (host) => existsSync(host.marker) ? readFileSync(host.marker, "utf8").trim().split("\n") : [];

test("P720 installing from a second Host leaves hooks.json unchanged and the group names no Host", () => {
  const a = hostInstall("install-A");
  const b = hostInstall("install-B");
  const home = join(root, "home-install");
  const userGroup = { "my-own": { Stop: [{ type: "command", command: "/usr/bin/true", timeout: 5 }] } };
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(agyHooksPath(home), JSON.stringify(userGroup));
  const hostA = installOysterunAgyHooks({ homeDir: home, group: a.group() });
  assert.deepEqual([hostA.installed, hostA.changed], [true, true]);
  const afterA = readFileSync(agyHooksPath(home), "utf8");
  const hostB = installOysterunAgyHooks({ homeDir: home, group: b.group() });
  assert.deepEqual([hostB.installed, hostB.changed], [true, false]);
  assert.equal(readFileSync(agyHooksPath(home), "utf8"), afterA);
  const written = JSON.parse(afterA);
  assert.deepEqual(written["my-own"], userGroup["my-own"]);
  for (const path of [process.execPath, a.script, b.script, AGY_HOOK_SCRIPT_PATH]) {
    assert.equal(afterA.includes(path), false, path);
  }
});

test("P720 each agy runs its own Host's hook, also after the other Host's install is deleted", () => {
  const a = hostInstall("A");
  const b = hostInstall("B");
  // Host B started agy last, so hooks.json holds what B wrote.
  const commands = commandsOf(b.group());
  for (const [event, command] of commands) {
    for (const host of [a, b]) {
      const run = runAsAgy(command, host.env);
      assert.equal(run.status, 0, `${event}: ${run.stderr}`);
      assert.equal(run.stdout.trim(), "{}");
    }
  }
  assert.deepEqual(ran(a), [...OYSTERUN_AGY_HOOK_EVENTS]);
  assert.deepEqual(ran(b), [...OYSTERUN_AGY_HOOK_EVENTS]);

  rmSync(b.dir, { recursive: true, force: true });
  for (const [, command] of commands) {
    assert.equal(runAsAgy(command, a.env).status, 0);
  }
  assert.deepEqual(ran(a), [...OYSTERUN_AGY_HOOK_EVENTS, ...OYSTERUN_AGY_HOOK_EVENTS]);
});

test("P720 an agy without the Oysterun environment gets {} and runs no Oysterun code", () => {
  const a = hostInstall("terminal-check");
  for (const [event, command] of commandsOf(a.group())) {
    const run = runAsAgy(command, {});
    assert.equal(run.status, 0, event);
    assert.equal(run.stdout.trim(), "{}");
  }
  assert.deepEqual(ran(a), []);
});

test("P720 install paths with spaces work", () => {
  const spaced = hostInstall("spaced", "Host with spaces/install dir");
  const [, stop] = commandsOf(spaced.group()).find(([event]) => event === "Stop");
  const run = runAsAgy(stop, spaced.env);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(ran(spaced), ["Stop"]);
});

test("P720 the product hook script runs through the neutral command and records to its Session spool", () => {
  const spool = join(root, "session-spool.jsonl");
  const [, stop] = commandsOf(buildOysterunAgyHookGroup()).find(([event]) => event === "Stop");
  const run = runAsAgy(stop, {
    [OYSTERUN_AGY_HOOK_NODE_ENV]: process.execPath,
    [OYSTERUN_AGY_HOOK_SCRIPT_ENV]: AGY_HOOK_SCRIPT_PATH,
    [OYSTERUN_AGY_HOOK_SPOOL_ENV]: spool,
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), "{}");
  const records = readFileSync(spool, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(records.length, 1);
  assert.equal(records[0].fully_idle, true);
});
