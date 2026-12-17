#!/usr/bin/env node

// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  detectProviderInstallation,
  detectProviderInstallations,
} from "./provider-command-detection.mjs";

function executable(path, body = "exit 0") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`, "utf8");
  chmodSync(path, 0o755);
  return path;
}

test("P425 detects all provider versions concurrently without caching", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p425-concurrent-"));
  try {
    const bin = join(root, "bin");
    for (const command of ["claude", "codex", "grok", "agy", "opencode"]) {
      executable(join(bin, command));
    }
    let active = 0;
    let peak = 0;
    const calls = [];
    const versionProbeFn = async (command) => {
      calls.push(command);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      if (command.endsWith("/grok")) return "grok 1.0.70\nignored";
      if (command.endsWith("/agy")) return "1.5.3\nignored";
      if (command.endsWith("/opencode")) return "1.19.5\n";
      if (command.endsWith("/codex")) return "codex-cli 0.72.0\nignored";
      return "2.0.45 (Claude Code)\nignored";
    };

    const first = await detectProviderInstallations(
      {},
      {
        env: { HOME: root, PATH: bin },
        fallbackDirectories: [],
        versionProbeFn,
      }
    );
    assert.equal(peak, 5);
    assert.equal(calls.length, 5);
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(first).map(([id, installation]) => [
          id,
          installation.state,
        ])
      ),
      { claude: "installed", codex: "installed", xai: "installed", agy: "installed", opencode: "installed" }
    );
    assert.equal(first.agy.version, "1.5.3");
    assert.equal(first.opencode.version, "1.19.5");
    assert.equal("background_subagents_supported" in first.opencode, false, "P645: no Background subagents flag");
    assert.equal(first.claude.version, "2.0.45 (Claude Code)");
    assert.equal(first.codex.version, "codex-cli 0.72.0");
    assert.equal(first.xai.version, "1.0.70");
    assert.equal(first.claude.source, "automatic");
    assert.equal(first.claude.command_path, join(bin, "claude"));
    assert.match(first.claude.checked_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(first.claude.duration_ms >= 0);

    await detectProviderInstallations(
      {},
      {
        env: { HOME: root, PATH: bin },
        fallbackDirectories: [],
        versionProbeFn,
      }
    );
    assert.equal(calls.length, 10, "each request must probe all providers again");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P425 reports configured, missing, disabled, failed, and old-version states", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p425-states-"));
  try {
    const bin = join(root, "bin");
    const claude = executable(join(bin, "claude"));
    executable(join(bin, "codex"));
    const grok = executable(join(bin, "grok"));

    const configured = await detectProviderInstallation("claude", {
      config: {
        claude_command: claude,
        provider_command_intent: { claude: "manual" },
      },
      env: { HOME: root, PATH: bin },
      fallbackDirectories: [],
      versionProbeFn: async () => "Claude Code 2.0.45",
    });
    assert.equal(configured.state, "installed");
    assert.equal(configured.source, "configured");

    const missing = await detectProviderInstallation("claude", {
      config: {
        claude_command: join(root, "missing-claude"),
        provider_command_intent: { claude: "manual" },
      },
      env: { HOME: root, PATH: bin },
      fallbackDirectories: [],
    });
    assert.equal(missing.state, "not_installed");
    assert.equal(missing.reason, "invalid_configured_path");
    assert.equal(missing.command_path, null);

    const disabled = await detectProviderInstallation("codex", {
      config: { provider_command_intent: { codex: "disabled" } },
      env: { HOME: root, PATH: bin },
      fallbackDirectories: [],
    });
    assert.equal(disabled.reason, "explicitly_disabled");

    const failed = await detectProviderInstallation("codex", {
      env: { HOME: root, PATH: bin },
      fallbackDirectories: [],
      versionProbeFn: async () => {
        const error = new Error("fixture version failure");
        error.code = "EFAIL";
        throw error;
      },
    });
    assert.equal(failed.reason, "version_check_failed");
    assert.equal(failed.command_path, null);

    const oldGrok = await detectProviderInstallation("xai", {
      config: {
        grok_command: grok,
        provider_command_intent: { xai: "manual" },
      },
      env: { HOME: root, PATH: bin },
      fallbackDirectories: [],
      versionProbeFn: async () => "grok 1.0.24",
    });
    assert.equal(oldGrok.state, "update_required");
    assert.equal(oldGrok.reason, "version_too_old");
    assert.equal(oldGrok.version, "1.0.24");
    assert.equal(oldGrok.minimum_version, "1.0.25");
    assert.equal(oldGrok.command_path, grok);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("P425 bounds a provider version check and returns a timeout state", async () => {
  const root = mkdtempSync(join(tmpdir(), "oysterun-p425-timeout-"));
  try {
    const command = executable(join(root, "bin", "claude"), "sleep 2");
    const startedAt = Date.now();
    const installation = await detectProviderInstallation("claude", {
      config: {
        claude_command: command,
        provider_command_intent: { claude: "manual" },
      },
      env: { HOME: root, PATH: "" },
      fallbackDirectories: [],
      timeoutMs: 50,
    });
    assert.equal(installation.state, "not_installed");
    assert.equal(installation.reason, "detection_timed_out");
    assert.equal(installation.command_path, null);
    assert.ok(Date.now() - startedAt < 1_000, "timeout must not wait for command exit");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
