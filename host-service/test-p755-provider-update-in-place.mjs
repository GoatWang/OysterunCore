// P755 (provider contract 2026-12-05, Owner Q4-Q5 2026-12-06): an agreed provider update
// changes the user's own installation in place: the npm prefix that owns the selected
// command. Nothing is written to the Host's own prefix, no second copy is installed and no
// npm setting changes. Installations Oysterun cannot update in place get a plain reason and
// the one-line manual command in the weekly Mail. Real npm, scratch prefixes, no network.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createProviderUpdateChannel } from "./provider-update-channel.mjs";
import { weeklyProviderMail } from "./weekly-provider-mail.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "p755-")));
process.on("exit", () => {
  try { execFileSync("/bin/chmod", ["-R", "u+w", root]); } catch { /* best effort before removal */ }
  rmSync(root, { recursive: true, force: true });
});
const nodeBin = dirname(process.execPath);
const REG = "https://registry.npmjs.org/";
const home = join(root, "home");
mkdirSync(home, { recursive: true });
const baseEnv = {
  PATH: `${nodeBin}:/usr/bin:/bin`, HOME: home, TMPDIR: process.env.TMPDIR || tmpdir(),
  npm_config_cache: join(root, "npm-cache"), npm_config_update_notifier: "false",
  npm_config_audit: "false", npm_config_fund: "false", npm_config_offline: "true",
};

let counter = 0;
function prefix(label) {
  const dir = join(root, `${label}-${++counter}`);
  mkdirSync(join(dir, "lib", "node_modules"), { recursive: true });
  mkdirSync(join(dir, "bin"), { recursive: true });
  return dir;
}
function tarball(name, bin, version, { body, scripts } = {}) {
  const dir = join(root, `pkg-${bin}-${version}-${++counter}`, "package");
  mkdirSync(join(dir, "bin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, bin: { [bin]: `bin/${bin}` }, ...(scripts ? { scripts } : {}) }));
  writeFileSync(join(dir, "bin", bin), body ?? `#!/bin/sh\necho "${bin}-cli ${version}"\n`);
  chmodSync(join(dir, "bin", bin), 0o755);
  if (scripts) writeFileSync(join(dir, "install-shared.sh"), `#!/bin/sh\nmkdir -p "$HOME/.grok/bin"\nprintf '#!/bin/sh\\necho "grok ${version}"\\n' > "$HOME/.grok/bin/grok"\nchmod 755 "$HOME/.grok/bin/grok"\n`);
  const file = join(root, `${bin}-${version}-${counter}.tgz`);
  execFileSync("/usr/bin/tar", ["-czf", file, "-C", dirname(dir), "package"]);
  const bytes = readFileSync(file);
  return { file, bytes, integrity: "sha512-" + createHash("sha512").update(bytes).digest("base64") };
}
const npm = (args, env = baseEnv) => execFileSync(join(nodeBin, "npm"), args, { env, encoding: "utf8" });
const version = (command, env = baseEnv) => execFileSync(command, ["--version"], { env, encoding: "utf8" }).trim();

function source(pkg, bin, versions) {
  const meta = { name: pkg, versions: Object.fromEntries(Object.entries(versions).map(([v, t]) =>
    [v, { name: pkg, version: v, dist: { tarball: `${REG}${pkg}/-/${bin}-${v}.tgz`, integrity: t.integrity } }])) };
  return async (url) => {
    if (url === REG + encodeURIComponent(pkg)) return new Response(JSON.stringify(meta));
    const hit = Object.entries(versions).find(([v]) => url === `${REG}${pkg}/-/${bin}-${v}.tgz`);
    if (hit) return new Response(hit[1].bytes);
    throw Error("unexpected url " + url);
  };
}
function channel({ id, command, fetchSource, approved, env = baseEnv, hostPrefix }) {
  const key = { claude: "claude_command", codex: "codex_command", xai: "grok_command", agy: "agy_command", opencode: "opencode_command" }[id];
  return createProviderUpdateChannel({
    config: () => ({ [key]: command, provider_command_intent: { [id]: "manual" } }),
    env, fetchSource, fallbackDirectories: [],
    approvedList: async () => ({ list: { providers: { [id]: approved } } }),
    ...(hostPrefix ? { hostPrefix } : {}),
  });
}
async function applyUpdate(ch, row) {
  const target = join(root, `download-${++counter}.tgz`);
  await ch.download(row.target, target);
  assert.equal(await ch.readInstalled(row), row.installed);
  await ch.install(row, target);
  return ch.readInstalled(row);
}
const PKG = "@openai/codex";

test("1-3. two npm prefixes: the copy the user runs is updated in place; the npm default prefix is untouched", async () => {
  const user = prefix("user-local");      // like ~/.local, where the selected command lives
  const npmDefault = prefix("npm-default"); // where a plain `npm install -g` writes
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", user, v1.file]);
  const command = join(user, "bin", "codex");
  const env = { ...baseEnv, NPM_CONFIG_PREFIX: npmDefault };
  const ch = channel({ id: "codex", command, env, fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }), approved: ["1.1.0"] });
  const row = await ch.inspect("codex");
  assert.equal(row.status, "available", JSON.stringify(row));
  assert.equal(row.binding.prefix, user, "the prefix that owns the command");
  assert.equal(await applyUpdate(ch, row), "1.1.0", "readback of the running command");
  assert.equal(version(command), "codex-cli 1.1.0");
  assert.deepEqual(readdirSync(join(npmDefault, "bin")), [], "no second copy in the npm default prefix");
  assert.equal(existsSync(join(home, ".npmrc")), false, "no npm setting written");
});

// P755 review C1: on the Owner's Mac npm's default global prefix is Oysterun's Node folder
// (~/.local/bin/npm links to that Node's npm, no ~/.npmrc prefix). A bare `npm install -g`
// would update the copy the user does not run, so the manual line names the user's prefix.
function ownersMac() {
  const own = prefix("oysterun-node");      // Oysterun's bundled Node folder, with its npm
  symlinkSync(join(nodeBin, "npm"), join(own, "bin", "npm"));
  const local = prefix("home-local");       // like ~/.local: the user's own npm folder
  symlinkSync(join(own, "bin", "npm"), join(local, "bin", "npm"));
  return { own, local };
}
function channelWith({ command, hostPrefix, userPath, fetchSource }) {
  return createProviderUpdateChannel({
    config: () => ({ codex_command: command, provider_command_intent: { codex: "manual" } }),
    env: baseEnv, fetchSource, fallbackDirectories: [], hostPrefix, userPath: () => userPath,
    approvedList: async () => ({ list: { providers: { codex: ["1.1.0"] } } }),
  });
}

test("C1: a copy in Oysterun's Node folder: the manual line installs into the user's own npm folder", async () => {
  const { own, local } = ownersMac();
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", own, v1.file]);
  const row = await channelWith({ command: join(own, "bin", "codex"), hostPrefix: own,
    userPath: `${join(local, "bin")}:/usr/bin:/bin`, fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }) }).inspect("codex");
  assert.equal(row.status, "report_only");
  assert.deepEqual(row.manual, {
    reason: "This copy belongs to the Node that Oysterun bundles for itself, not to your own installation; Oysterun does not update it",
    command: `npm install -g --prefix '${local}' @openai/codex@1.1.0`,
  });
  assert.doesNotMatch(row.manual.command, new RegExp(own), "never Oysterun's Node folder");
});

test("C1: without a provable user npm folder there is no npm line, only the official instructions", async () => {
  const { own } = ownersMac();
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", own, v1.file]);
  const fetchSource = source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 });
  for (const userPath of [null, "/usr/bin:/bin", `${join(own, "bin")}:/usr/bin`]) {
    const row = await channelWith({ command: join(own, "bin", "codex"), hostPrefix: own, userPath, fetchSource }).inspect("codex");
    assert.equal(row.status, "report_only", String(userPath));
    assert.equal(row.manual.command, null, `${userPath}: no bare npm line`);
    assert.equal(row.manual.instructions, "https://github.com/openai/codex#installing-and-running-codex-cli");
  }
  const mail = weeklyProviderMail({ week: "2026-12-07", rows: [{ id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0",
    status: "report_only", reason: "x", manual: { reason: "x", command: null, instructions: "https://github.com/openai/codex#installing-and-running-codex-cli" } }] });
  assert.match(mail.bodyHtml, /Install your own copy: https:\/\/github\.com\/openai\/codex#installing-and-running-codex-cli/);
  assert.doesNotMatch(mail.bodyHtml, /npm install/);
});

test("C1: an unverifiable path uses the same rule", async () => {
  const { own, local } = ownersMac();
  const custom = join(root, "custom-tools", "codex");
  mkdirSync(dirname(custom), { recursive: true });
  writeFileSync(custom, '#!/bin/sh\necho "codex-cli 1.0.0"\n');
  chmodSync(custom, 0o755);
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  const row = await channelWith({ command: custom, hostPrefix: own, userPath: join(local, "bin"),
    fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }) }).inspect("codex");
  assert.deepEqual(row.manual, { reason: `Not an npm installation Oysterun can verify (${custom})`,
    command: `npm install -g --prefix '${local}' @openai/codex@1.1.0` });
});

test("4. Grok: the owning package is updated in place; success is the running grok --version", async () => {
  const user = prefix("grok-user");
  const pkg = "@xai-official/grok";
  // The package's command runs the shared ~/.grok/bin/grok that its install script writes.
  const body = '#!/bin/sh\nexec "$HOME/.grok/bin/grok" "$@"\n';
  const scripts = { postinstall: "sh install-shared.sh" };
  const v50 = tarball(pkg, "grok", "1.0.50", { body, scripts });
  const v70 = tarball(pkg, "grok", "1.0.70", { body, scripts });
  const v80 = tarball(pkg, "grok", "1.0.80", { body, scripts });
  npm(["install", "--global", "--prefix", user, v70.file]);
  npm(["install", "--global", "--prefix", user, v50.file, "--ignore-scripts"]);   // package 1.0.50, shared binary 1.0.70
  const command = join(user, "bin", "grok");
  assert.equal(version(command), "grok 1.0.70");
  const ch = channel({ id: "xai", command, fetchSource: source(pkg, "grok", { "1.0.50": v50, "1.0.70": v70, "1.0.80": v80 }), approved: ["1.0.80"] });
  const row = await ch.inspect("xai");
  assert.equal(row.status, "available", JSON.stringify(row));
  assert.equal(row.installed, "1.0.70", "the running version, not the package's 1.0.50");
  assert.equal(row.binding.sharedExecutable, true);
  assert.equal(await applyUpdate(ch, row), "1.0.80");
  assert.equal(version(command), "grok 1.0.80");
});

test("5. not an npm installation: Claude Code installer and Homebrew get their own command", async () => {
  const claudeVersions = join(home, ".local", "share", "claude", "versions");
  mkdirSync(claudeVersions, { recursive: true });
  writeFileSync(join(claudeVersions, "2.1.0"), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n');
  chmodSync(join(claudeVersions, "2.1.0"), 0o755);
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  symlinkSync(join(claudeVersions, "2.1.0"), join(home, ".local", "bin", "claude"));
  const claudeFetch = async () => new Response(JSON.stringify({ versions: { "2.1.0": {}, "2.2.0": {} } }));
  const claude = await channel({ id: "claude", command: join(home, ".local", "bin", "claude"), fetchSource: claudeFetch, approved: ["2.2.0"] }).inspect("claude");
  assert.equal(claude.status, "report_only");
  assert.deepEqual(claude.manual, { reason: "Installed with the Claude Code installer, not with npm", command: "claude update" });

  const cellar = join(root, "brew", "Cellar", "codex", "1.0.0", "bin");
  mkdirSync(cellar, { recursive: true });
  writeFileSync(join(cellar, "codex"), '#!/bin/sh\necho "codex-cli 1.0.0"\n');
  chmodSync(join(cellar, "codex"), 0o755);
  mkdirSync(join(root, "brew", "bin"), { recursive: true });
  symlinkSync(join(cellar, "codex"), join(root, "brew", "bin", "codex"));
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  const brew = await channel({ id: "codex", command: join(root, "brew", "bin", "codex"),
    fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }), approved: ["1.1.0"] }).inspect("codex");
  assert.equal(brew.status, "report_only");
  assert.deepEqual(brew.manual, { reason: "Installed with Homebrew; Oysterun does not update Homebrew installs", command: "brew upgrade codex" });
});

test("an unwritable prefix is not updated; the manual command names that prefix", async (t) => {
  const locked = prefix("locked");
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", locked, v1.file]);
  chmodSync(join(locked, "lib", "node_modules"), 0o555);
  t.after(() => chmodSync(join(locked, "lib", "node_modules"), 0o755));
  const row = await channel({ id: "codex", command: join(locked, "bin", "codex"),
    fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }), approved: ["1.1.0"] }).inspect("codex");
  assert.equal(row.status, "report_only");
  assert.deepEqual(row.manual, { reason: `Oysterun cannot write to ${locked}`, command: `npm install -g --prefix '${locked}' @openai/codex@1.1.0` });
});

test("a command symlinked into another npm folder is not updated through the wrong prefix", async () => {
  const owner = prefix("owner");
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", owner, v1.file]);
  const elsewhere = join(root, "custom", "bin");
  mkdirSync(elsewhere, { recursive: true });
  symlinkSync(join(owner, "bin", "codex"), join(elsewhere, "codex"));
  const row = await channel({ id: "codex", command: join(elsewhere, "codex"),
    fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }), approved: ["1.1.0"] }).inspect("codex");
  assert.equal(row.status, "report_only");
  assert.deepEqual(row.manual, { reason: `The command links into another npm folder (${owner})`, command: `npm install -g --prefix '${owner}' @openai/codex@1.1.0` });
  assert.equal(version(join(owner, "bin", "codex")), "codex-cli 1.0.0");
});

test("agy and OpenCode 2 update themselves: their own command is the manual step", async () => {
  const fake = (name, out) => {
    const path = join(root, "self", name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/sh\necho "${out}"\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const agy = await channel({ id: "agy", command: fake("agy", "1.0.0"), approved: ["1.1.0"],
    fetchSource: async () => new Response("rel-cli-1.0.0 rel-cli-1.1.0") }).inspect("agy");
  assert.deepEqual([agy.status, agy.manual], ["report_only", { reason: "Antigravity CLI updates itself", command: "agy update" }]);
  const opencode = await channel({ id: "opencode", command: fake("opencode", "2.0.0"), approved: ["2.1.0"],
    fetchSource: async () => new Response(JSON.stringify([{ tag_name: "v2.1.0" }, { tag_name: "v2.0.0" }])) }).inspect("opencode");
  assert.deepEqual([opencode.status, opencode.manual], ["report_only", { reason: "OpenCode 2 updates itself", command: "opencode upgrade 2.1.0" }]);
});

test("the weekly Mail row says why and gives the one-line command", () => {
  const mail = weeklyProviderMail({ week: "2026-12-07", rows: [
    { id: "claude", name: "Claude Code", installed: "2.1.0", latest: "2.2.0", status: "report_only",
      reason: "Installed with the Claude Code installer, not with npm",
      manual: { reason: "Installed with the Claude Code installer, not with npm", command: "claude update" } },
    { id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0", status: "current" },
  ] });
  assert.match(mail.bodyHtml,
    /<td>Claude Code<\/td><td>2\.1\.0<\/td><td>2\.1\.0<\/td><td>Update by hand · Installed with the Claude Code installer, not with npm · Update it yourself: claude update<\/td>/);
  assert.match(mail.title, /1 update by hand/);
});

// P755 verifier corrections (team-engineer2-r1205): (a) a user command that resolves into Oysterun's
// bundled Node never gets a --prefix inside it; (b) every path in a manual command is shell-quoted.
test("a user ~/bin link into Oysterun's bundled Node: no --prefix inside it; the user's npm folder instead", async () => {
  const { own, local } = ownersMac();
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", own, v1.file]);
  const userBin = join(root, `user-home-bin-${++counter}`);
  mkdirSync(userBin, { recursive: true });
  symlinkSync(join(own, "bin", "codex"), join(userBin, "codex"));
  const fetchSource = source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 });
  const withUserNpm = await channelWith({ command: join(userBin, "codex"), hostPrefix: own, userPath: join(local, "bin"), fetchSource }).inspect("codex");
  assert.equal(withUserNpm.status, "report_only");
  assert.equal(withUserNpm.manual.reason, "This copy belongs to the Node that Oysterun bundles for itself, not to your own installation; Oysterun does not update it");
  assert.equal(withUserNpm.manual.command, `npm install -g --prefix '${local}' @openai/codex@1.1.0`);
  const noUserNpm = await channelWith({ command: join(userBin, "codex"), hostPrefix: own, userPath: "/usr/bin", fetchSource }).inspect("codex");
  assert.equal(noUserNpm.manual.command, null);
  assert.equal(JSON.stringify([withUserNpm.manual, noUserNpm.manual]).includes(own), false, "no command names Oysterun's Node folder");
});

test("paths with spaces and quotes are shell-quoted so the manual command runs as one argument", async (t) => {
  const odd = join(root, `read only npm's-${++counter}`);
  mkdirSync(join(odd, "lib", "node_modules"), { recursive: true });
  mkdirSync(join(odd, "bin"), { recursive: true });
  const v1 = tarball(PKG, "codex", "1.0.0");
  const v2 = tarball(PKG, "codex", "1.1.0");
  npm(["install", "--global", "--prefix", odd, v1.file]);
  chmodSync(join(odd, "lib", "node_modules"), 0o555);
  t.after(() => chmodSync(join(odd, "lib", "node_modules"), 0o755));
  const row = await channel({ id: "codex", command: join(odd, "bin", "codex"),
    fetchSource: source(PKG, "codex", { "1.0.0": v1, "1.1.0": v2 }), approved: ["1.1.0"] }).inspect("codex");
  assert.equal(row.reason, `Oysterun cannot write to ${odd}`);
  // The shell reads the command back into exactly the intended arguments.
  const words = execFileSync("/bin/sh", ["-c", `set -- ${row.manual.command}; printf '%s\\n' "$@"`], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(words, ["npm", "install", "-g", "--prefix", odd, "@openai/codex@1.1.0"]);
});
