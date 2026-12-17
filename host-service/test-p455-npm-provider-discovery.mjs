// P455 (Owner 2026-11-08): Codex, Claude and Grok installed with `npm install -g` after Oysterun
// are found without a manual path. npm puts global commands in <prefix>/bin on macOS and Linux.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildProviderLaunchPath,
  resolveProviderCommand,
} from "./provider-command-detection.mjs";

const NAMES = { claude: "claude", codex: "codex", xai: "grok" };
const home = () => mkdtempSync(join(tmpdir(), "p455-npm-home-"));
const install = (bin, name) => {
  mkdirSync(bin, { recursive: true });
  const path = join(bin, name);
  writeFileSync(path, "#!/usr/bin/env node\n", { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
};
const plainEnv = (homeDir, extra = {}) => ({ HOME: homeDir, PATH: "/p455-empty-path", ...extra });
const resolve = (provider, homeDir, env, config = {}) =>
  resolveProviderCommand(provider, { config, env, homeDir, fallbackDirectories: undefined });

// P759 (P757 scope 2): ~/.local/npm/bin is no longer a hard-coded fallback; a user who has that
// prefix has it in ~/.npmrc (next test) and on their terminal PATH.
test("~/.local/npm/bin alone is not searched; the same prefix in ~/.npmrc is", () => {
  const h = home();
  try {
    for (const [provider, name] of Object.entries(NAMES)) {
      const path = install(join(h, ".local", "npm", "bin"), name);
      assert.equal(resolve(provider, h, plainEnv(h)).status, "not_found", provider);
      writeFileSync(join(h, ".npmrc"), "prefix=~/.local/npm\n");
      const result = resolve(provider, h, plainEnv(h));
      assert.equal(result.command, path, provider);
      assert.equal(result.source, "npmrc_prefix", provider);
      rmSync(join(h, ".npmrc"));
    }
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("a prefix the user set in ~/.npmrc is found (macOS and Linux layout <prefix>/bin)", () => {
  const h = home();
  try {
    writeFileSync(join(h, ".npmrc"), "fund=false\nprefix=~/.npm-global\n");
    const path = install(join(h, ".npm-global", "bin"), "codex");
    const result = resolve("codex", h, plainEnv(h));
    assert.equal(result.command, path);
    assert.equal(result.source, "npmrc_prefix");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("NPM_CONFIG_PREFIX is found", () => {
  const h = home();
  try {
    const prefix = join(h, "custom-prefix");
    const path = install(join(prefix, "bin"), "claude");
    const result = resolve("claude", h, plainEnv(h, { NPM_CONFIG_PREFIX: prefix }));
    assert.equal(result.command, path);
    assert.equal(result.source, "npm_env_prefix");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("PATH still wins, a manual path still wins, and a broken manual path is not replaced", () => {
  const h = home();
  try {
    install(join(h, ".local", "npm", "bin"), "codex");
    const onPath = install(join(h, "on-path"), "codex");
    assert.equal(resolve("codex", h, plainEnv(h, { PATH: join(h, "on-path") })).command, onPath);
    const manual = install(join(h, "manual"), "codex-custom");
    const chosen = resolve("codex", h, plainEnv(h), { codex_command: manual, provider_command_intent: { codex: "manual" } });
    assert.equal(chosen.command, manual);
    assert.equal(chosen.source, "configured");
    const broken = resolve("codex", h, plainEnv(h), { codex_command: join(h, "missing", "codex"), provider_command_intent: { codex: "manual" } });
    assert.equal(broken.status, "invalid_configured_path");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("the provider launch PATH includes the npm bin folder and Node, so `#!/usr/bin/env node` runs", () => {
  const h = home();
  try {
    writeFileSync(join(h, ".npmrc"), "prefix=~/.local/npm\n");
    const bin = join(h, ".local", "npm", "bin");
    install(bin, "codex");
    const launchPath = buildProviderLaunchPath({ env: plainEnv(h), homeDir: h, nodeBin: process.execPath }).split(":");
    assert.ok(launchPath.includes(bin), launchPath.join(":"));
    assert.ok(launchPath.includes(join(process.execPath, "..")));
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});
