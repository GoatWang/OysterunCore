// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import test from "node:test";
import { getProvider } from "./provider-registry.mjs";
import {
  resolvePromptShortcutConflicts,
  scanProviderPromptShortcuts,
} from "./provider-prompt-shortcuts.mjs";

test("P033 provider registry separates prompt shortcuts from native commands", () => {
  const claude = getProvider("claude");
  const codex = getProvider("codex");

  for (const provider of [claude, codex]) {
    assert.equal(provider.capabilities.nativeCommands, false);
    assert.equal(provider.controls.nativeCommands, false);
    assert.equal(provider.promptShortcuts.recursive, true);
    assert.equal(provider.promptShortcuts.extension, ".md");
  }
  assert.deepEqual(claude.nativeConfig, {});
  assert.equal(claude.promptShortcuts.directory, ".claude/commands");
  assert.equal(codex.promptShortcuts.directory, ".codex/prompts");
});

test("P033 scanner discovers direct and nested Claude and Codex prompt files", () => {
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p033-prompts-"));
  try {
    const claudeRoot = join(agentFolder, ".claude", "commands");
    const codexRoot = join(agentFolder, ".codex", "prompts");
    mkdirSync(join(claudeRoot, "reports"), { recursive: true });
    mkdirSync(join(codexRoot, "reports"), { recursive: true });
    writeFileSync(join(claudeRoot, "report.md"), "# Claude Report\n");
    writeFileSync(
      join(claudeRoot, "reports", "daily.md"),
      "\n## Claude Daily\n"
    );
    writeFileSync(join(claudeRoot, "ignored.txt"), "ignored\n");
    writeFileSync(join(codexRoot, "report.md"), "# Codex Report\n");
    writeFileSync(join(codexRoot, "reports", "daily.md"), "# Codex Daily\n");
    symlinkSync(join(claudeRoot, "report.md"), join(claudeRoot, "linked.md"));
    symlinkSync(
      join(claudeRoot, "reports"),
      join(claudeRoot, "linked-reports")
    );

    const claude = scanProviderPromptShortcuts({
      agentFolder,
      provider: "claude",
    });
    assert.deepEqual(
      claude.shortcuts.map((entry) => entry.name),
      ["report", "reports/daily"]
    );
    assert.deepEqual(
      claude.shortcuts.map((entry) => entry.insert_path),
      ["@.claude/commands/report.md", "@.claude/commands/reports/daily.md"]
    );
    assert.deepEqual(
      claude.shortcuts.map((entry) => entry.title),
      ["Claude Report", "Claude Daily"]
    );
    assert.deepEqual(claude.skipped, [
      { relative_path: "linked-reports", reason: "symlink" },
      { relative_path: "linked.md", reason: "symlink" },
    ]);

    const codex = scanProviderPromptShortcuts({
      agentFolder,
      provider: "codex",
    });
    assert.deepEqual(
      codex.shortcuts.map((entry) => entry.name),
      ["report", "reports/daily"]
    );
    assert.deepEqual(
      codex.shortcuts.map((entry) => entry.insert_path),
      ["@.codex/prompts/report.md", "@.codex/prompts/reports/daily.md"]
    );
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
  }
});

test("P033 scanner treats a missing provider prompt directory as empty", () => {
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p033-empty-"));
  try {
    const result = scanProviderPromptShortcuts({
      agentFolder,
      provider: "codex",
    });
    assert.equal(result.providerSupported, true);
    assert.deepEqual(result.shortcuts, []);
    assert.deepEqual(result.conflicts, []);
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
  }
});

test("P033 scanner resolves case-insensitive name conflicts deterministically", () => {
  const result = resolvePromptShortcutConflicts([
    {
      name: "daily",
      relative_path: "daily.md",
    },
    {
      name: "Daily",
      relative_path: "Daily.md",
    },
  ]);
  assert.deepEqual(result.shortcuts, [
    {
      name: "Daily",
      relative_path: "Daily.md",
    },
  ]);
  assert.deepEqual(result.conflicts, [
    {
      name: "daily",
      kept_relative_path: "Daily.md",
      omitted_relative_path: "daily.md",
      reason: "case_insensitive_name_conflict",
    },
  ]);
});

test("P033 scanner rejects a prompt root that escapes through a parent symlink", () => {
  const agentFolder = mkdtempSync(join(tmpdir(), "oysterun-p033-agent-"));
  const outsideFolder = mkdtempSync(join(tmpdir(), "oysterun-p033-outside-"));
  try {
    mkdirSync(join(outsideFolder, "commands"), { recursive: true });
    mkdirSync(join(agentFolder, ".claude"), { recursive: true });
    rmSync(join(agentFolder, ".claude"), { recursive: true });
    symlinkSync(outsideFolder, join(agentFolder, ".claude"));
    assert.throws(
      () =>
        scanProviderPromptShortcuts({
          agentFolder,
          provider: "claude",
        }),
      /escapes the agent folder/
    );
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
    rmSync(outsideFolder, { recursive: true, force: true });
  }
});

test("P033 scanner skips an internal symlink component", () => {
  const agentFolder = mkdtempSync(
    join(tmpdir(), "oysterun-p033-internal-link-")
  );
  try {
    const providerConfig = join(agentFolder, "provider-config");
    mkdirSync(join(providerConfig, "prompts"), { recursive: true });
    writeFileSync(join(providerConfig, "prompts", "report.md"), "# Report\n");
    symlinkSync(providerConfig, join(agentFolder, ".codex"));
    const result = scanProviderPromptShortcuts({
      agentFolder,
      provider: "codex",
    });
    assert.deepEqual(result.shortcuts, []);
    assert.deepEqual(result.skipped, [
      { relative_path: ".", reason: "symlink" },
    ]);
  } finally {
    rmSync(agentFolder, { recursive: true, force: true });
  }
});

test(
  "P033 scanner reports an unreadable existing prompt directory",
  { skip: typeof process.getuid === "function" && process.getuid() === 0 },
  () => {
    const agentFolder = mkdtempSync(
      join(tmpdir(), "oysterun-p033-unreadable-")
    );
    const promptRoot = join(agentFolder, ".codex", "prompts");
    try {
      mkdirSync(promptRoot, { recursive: true });
      chmodSync(promptRoot, 0o000);
      assert.throws(
        () =>
          scanProviderPromptShortcuts({
            agentFolder,
            provider: "codex",
          }),
        /EACCES|permission denied/i
      );
    } finally {
      chmodSync(promptRoot, 0o700);
      rmSync(agentFolder, { recursive: true, force: true });
    }
  }
);
