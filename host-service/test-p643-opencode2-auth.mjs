#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// P643 (proposal 20261122_14, Owner 2026-11-22): OpenCode 2.x keeps its
// sign-ins in its own database and no longer writes auth.json. Oysterun reads
// them with `opencode auth list --format json` on 2.x and keeps reading
// auth.json on 1.x. The fake `opencode` below prints the shapes recorded from
// real OpenCode 2.3.2 (no credential value in the output) and 1.19.5.
const inheritedConfigDir = process.env.OYSTERUN_CONFIG_DIR;
const fileConfigRoot = mkdtempSync(join(tmpdir(), "oysterun-p643-config-"));
process.env.OYSTERUN_CONFIG_DIR = join(fileConfigRoot, "host");
test.after(() => {
  if (inheritedConfigDir === undefined) delete process.env.OYSTERUN_CONFIG_DIR;
  else process.env.OYSTERUN_CONFIG_DIR = inheritedConfigDir;
  rmSync(fileConfigRoot, { recursive: true, force: true });
});

const { parseOpencodeAuthListJson, readOpencodeSignedInProviders, opencodeAuthPath } =
  await import("./opencode-auth.mjs");
const { ProviderAuthManager } = await import("./provider-auth.mjs");
const { discoverOpencodeProviderModels } = await import("./opencode-acp-model-discovery.mjs");

// Recorded from OpenCode 2.3.2 `opencode auth list --format json` (values replaced).
const AUTH_LIST_2X = [
  { id: "openai", name: "OpenAI", connections: [{ type: "credential", id: "cred_x", label: "OpenAI", method: "oauth" }] },
];

function fakeOpencode(root, { version, authList, authListExit = 0 }) {
  const command = join(root, "opencode");
  const log = join(root, "calls.log");
  const listFile = join(root, "auth-list.json");
  writeFileSync(listFile, typeof authList === "string" ? authList : JSON.stringify(authList ?? []));
  writeFileSync(
    command,
    [
      "#!/bin/sh",
      `echo "$*" >> "${log}"`,
      `if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi`,
      `if [ "$1 $2 $3 $4" = "auth list --format json" ]; then cat "${listFile}"; exit ${authListExit}; fi`,
      'echo "unexpected $*" >&2; exit 2',
      "",
    ].join("\n")
  );
  chmodSync(command, 0o755);
  return { command, calls: () => readFileSync(log, "utf8").trim().split("\n") };
}

test("2.x auth list shape: integrations with a connection are signed in", () => {
  assert.deepEqual(parseOpencodeAuthListJson(JSON.stringify(AUTH_LIST_2X)), { status: "signed_in", providers: ["openai"] });
  assert.deepEqual(
    parseOpencodeAuthListJson(JSON.stringify([...AUTH_LIST_2X, { id: "anthropic", name: "Anthropic", connections: [] }])),
    { status: "signed_in", providers: ["openai"] },
    "an integration with no connection is not signed in"
  );
  assert.deepEqual(parseOpencodeAuthListJson("[]"), { status: "not_signed_in", providers: [] });
  assert.equal(parseOpencodeAuthListJson("OpenAI  OpenAI  stored").error_code, "opencode_auth_list_invalid_json");
  assert.equal(parseOpencodeAuthListJson('{"openai":{}}').error_code, "opencode_auth_list_invalid_shape");
  assert.equal(parseOpencodeAuthListJson('[{"id":"openai"}]').status, "unreadable", "missing connections is not guessed");
});

test("OpenCode 2.x: sign-ins come from `opencode auth list`, not auth.json", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p643-2x-"));
  try {
    // `opencode --version` on 2.x prints `opencode v2.3.2`, not the bare version.
    const fake = fakeOpencode(root, { version: "opencode v2.3.2", authList: AUTH_LIST_2X });
    // No auth.json exists under this HOME, the 2.x state that showed "not signed in".
    const env = { ...process.env, HOME: root, XDG_DATA_HOME: join(root, "data") };
    const read = await readOpencodeSignedInProviders({ command: fake.command, env });
    assert.deepEqual(read, { status: "signed_in", providers: ["openai"], source: "auth_list" });
    assert.deepEqual(fake.calls(), ["--version", "auth list --format json"]);

    const empty = fakeOpencode(mkdtempSync(join(root, "empty-")), { version: "opencode v2.3.2", authList: [] });
    assert.equal((await readOpencodeSignedInProviders({ command: empty.command, env })).status, "not_signed_in");
    const failing = fakeOpencode(mkdtempSync(join(root, "fail-")), { version: "opencode v2.3.2", authList: "", authListExit: 1 });
    const failed = await readOpencodeSignedInProviders({ command: failing.command, env });
    assert.equal(failed.status, "unreadable", "a failed command is not read as signed out");

    const status = await new ProviderAuthManager({ getCurrentConfig: () => ({ opencode_command: fake.command }) })
      .getStatus("opencode");
    assert.equal(status.state, "authenticated");
    assert.equal(status.authenticated, true);
    assert.deepEqual(status.signedInProviders, ["openai"]);
    assert.ok(!JSON.stringify(status).includes("cred_x"), "no connection detail is reported");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("OpenCode 1.x: sign-ins still come from auth.json", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p643-1x-"));
  try {
    const fake = fakeOpencode(root, { version: "1.19.5", authList: "must not be called" });
    const env = { ...process.env, HOME: root };
    delete env.XDG_DATA_HOME;
    assert.deepEqual(await readOpencodeSignedInProviders({ command: fake.command, env }),
      { status: "not_signed_in", providers: [], source: "auth_json" });
    mkdirSync(join(root, ".local", "share", "opencode"), { recursive: true });
    writeFileSync(opencodeAuthPath(env), JSON.stringify({ openai: { type: "oauth", refresh: "SECRET" } }));
    const read = await readOpencodeSignedInProviders({ command: fake.command, env });
    assert.deepEqual(read, { status: "signed_in", providers: ["openai"], source: "auth_json" });
    assert.ok(!JSON.stringify(read).includes("SECRET"));
    assert.ok(!fake.calls().some((call) => call.startsWith("auth")), "1.x never runs auth list");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("model discovery asks the sign-in reader with the resolved command", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p643-discovery-"));
  try {
    const fake = fakeOpencode(root, { version: "opencode v2.3.2", authList: [] });
    let received;
    await assert.rejects(
      () => discoverOpencodeProviderModels({
        config: { opencode_command: fake.command },
        configDir: root,
        cwd: root,
        readSignedInFn: (options) => {
          received = options;
          return { status: "not_signed_in", providers: [] };
        },
      }),
      { code: "opencode_authentication_required" }
    );
    assert.equal(received.command, fake.command);
    await assert.rejects(() => readOpencodeSignedInProviders({}), /requires the resolved opencode command/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
