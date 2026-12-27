// P872 comprehensive Core verification:
// Covers HP 1..6, 10, 12, 13, 14: daily 08:00 window, single consistent active-batch
// selection, empty-rows close, stale batch 409, unknown provider 400, persistent
// dismissedVersions semver state machine (skip V1, rollback <= V1, upgrade V2 > V1,
// local catch-up clearing without swallowing V2), offline multi-day single catch-up,
// zero user Mail/push, agy self-updating boundary + AGY_CLI_DISABLE_AUTO_UPDATE="true"
// in both provider-update-channel & provider-command-detection, view() manual projection
// boundary, and Playwright desktop + 390px mobile Final UI (available, skipped,
// report_only Copy update prompt success/failure, persistent same-day outcomes without
// notice replay, zero draft dirtying, zero Mail).
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import {
  setupThrough,
  finishBoundaryTests,
  tempConfigDir,
  routeTestServer,
  TEST_DASHBOARD_PASSWORD,
} from "./host-boundary-test-support.mjs";
import { hostStorageArea } from "./storage-layout.mjs";
import { WeeklyProviderUpdates, compareVersions, providerDay } from "./weekly-provider-updates.mjs";
import { createProviderUpdateChannel, buildManualUpdatePrompt } from "./provider-update-channel.mjs";
import { detectProviderInstallation } from "./provider-command-detection.mjs";

// ---- Part 1: Backend state machine, versioned skip, multi-batch, agy boundary ----
{
  const root = mkdtempSync(join(tmpdir(), "p872-unit-"));
  try {
    // 1A. Semver comparison (numeric, never string inequality: "2.1.10" > "2.1.9")
    assert.ok(compareVersions("2.1.10", "2.1.9") > 0);
    assert.ok(compareVersions("2.1.9", "2.1.10") < 0);
    assert.equal(compareVersions("1.5.1", "1.5.1"), 0);

    // 1B. HP 1, 2, 3, 6: daily window, versioned skip persistence, rollback, V2 re-prompt,
    //     local catch-up clearing without swallowing V2, and offline 3-day single catch-up.
    const dir = join(root, "state-machine");
    mkdirSync(dir, { recursive: true });
    let clock = new Date(2026, 11, 21, 7, 59); // Mon 07:59 -> not due yet
    let installed = "2.1.9";
    let approvedLatest = "2.1.10";
    let inspectCalls = 0;
    const channel = {
      inspect: async (id) => {
        inspectCalls += 1;
        if (compareVersions(approvedLatest, installed) <= 0) {
          return { id, name: "Claude Code", installed, latest: approvedLatest, status: "current" };
        }
        return {
          id,
          name: "Claude Code",
          installed,
          latest: approvedLatest,
          status: "available",
          binding: { command: "/fake/claude" },
          previous: { version: installed },
          target: { version: approvedLatest },
        };
      },
      readInstalled: async () => installed,
      download: async (spec, out) => writeFileSync(out, spec.version),
      install: async (_row, tar) => { installed = readFileSync(tar, "utf8"); },
    };

    const svc = new WeeklyProviderUpdates({ directory: dir, channel, ids: ["claude"], now: () => clock });
    await svc.tick();
    assert.equal(svc.view(), null, "07:59 before due has no active batch");
    assert.equal(inspectCalls, 0);

    // Mon 08:00 -> creates batch for 2026-12-21 with V1=2.1.10 available
    clock = new Date(2026, 11, 21, 8, 0);
    await svc.tick();
    const mon = svc.view();
    assert.equal(mon.day, "2026-12-21");
    assert.equal(mon.rows[0].status, "available");
    assert.equal(mon.rows[0].latest, "2.1.10");

    // Dismiss via close -> writes dismissed-versions.json atomically
    const afterClose = svc.decide({ batch: mon.batch, action: "close" });
    assert.equal(afterClose.rows[0].status, "skipped");
    assert.equal(existsSync(join(dir, "dismissed-versions.json")), true);
    assert.equal(JSON.parse(readFileSync(join(dir, "dismissed-versions.json"), "utf8")).versions.claude, "2.1.10");

    // Stale batch -> 409; unknown provider -> 400
    assert.throws(() => svc.decide({ batch: "stale-batch", action: "close" }), (err) => err.status === 409);
    assert.throws(() => svc.decide({ batch: mon.batch, action: "skip", id: "unknown" }), (err) => err.status === 400);

    // Next day Tue 08:00, same V1=2.1.10 -> new batch, stays skipped
    clock = new Date(2026, 11, 22, 8, 0);
    const restarted = new WeeklyProviderUpdates({ directory: dir, channel, ids: ["claude"], now: () => clock });
    await restarted.tick();
    const tue = restarted.view();
    assert.equal(tue.day, "2026-12-22");
    assert.notEqual(tue.batch, mon.batch);
    assert.equal(tue.rows[0].status, "skipped", "V1 remains skipped on next day");

    // Wed 08:00, candidate rollback 2.1.9.x? Use 2.1.9 installed -> 2.1.9? Let's test installed 2.1.8, dismissed 2.1.10, candidate rollback 2.1.9
    installed = "2.1.8";
    approvedLatest = "2.1.9";
    clock = new Date(2026, 11, 23, 8, 0);
    await restarted.tick();
    const wed = restarted.view();
    assert.equal(wed.day, "2026-12-23");
    assert.equal(wed.rows[0].status, "skipped", "lower rollback candidate <= V1 stays skipped");
    assert.equal(JSON.parse(readFileSync(join(dir, "dismissed-versions.json"), "utf8")).versions.claude, "2.1.10");

    // Thu 08:00, local catches up to V1=2.1.10 AND strictly newer V2=2.1.11 is available:
    // MUST clear stale dismissal AND still offer V2=2.1.11 (never swallow V2!)
    installed = "2.1.10";
    approvedLatest = "2.1.11";
    clock = new Date(2026, 11, 24, 8, 0);
    await restarted.tick();
    const thu = restarted.view();
    assert.equal(thu.day, "2026-12-24");
    assert.equal(thu.rows[0].status, "available", "clearing caught-up V1 must not swallow V2");
    assert.equal(thu.rows[0].latest, "2.1.11");
    assert.equal(JSON.parse(readFileSync(join(dir, "dismissed-versions.json"), "utf8")).versions.claude, undefined);

    // Dismiss V2=2.1.11, then jump 3 days offline to Sun 10:00 with V3=2.1.12 -> single catch-up batch for Sun only, V3 re-prompts
    restarted.decide({ batch: thu.batch, action: "skip", id: "claude" });
    const countBeforeOffline = inspectCalls;
    approvedLatest = "2.1.12";
    clock = new Date(2026, 11, 27, 10, 0);
    await restarted.tick();
    const sun = restarted.view();
    assert.equal(sun.day, "2026-12-27");
    assert.equal(sun.rows[0].status, "available", "V3 > V2 re-prompts");
    assert.equal(inspectCalls - countBeforeOffline, 1, "offline 3-day catch-up runs only ONCE for today");

    // 1C. HP 13: agy local-only boundary + AGY_CLI_DISABLE_AUTO_UPDATE="true" in BOTH
    //     provider-update-channel.mjs and provider-command-detection.mjs even when env omits it.
    const agyDir = join(root, "agy-probe");
    mkdirSync(agyDir, { recursive: true });
    const envCaptureA = join(agyDir, "env-channel.txt");
    const envCaptureB = join(agyDir, "env-detect.txt");
    const fakeAgyOld = join(agyDir, "agy-old");
    const fakeAgyOk = join(agyDir, "agy-ok");
    writeFileSync(
      fakeAgyOld,
      `#!/bin/sh\necho "FLAG=\${AGY_CLI_DISABLE_AUTO_UPDATE:-missing}" > "${envCaptureA}"\necho "1.5.0"\n`,
      { mode: 0o755 }
    );
    writeFileSync(
      fakeAgyOk,
      `#!/bin/sh\necho "FLAG=\${AGY_CLI_DISABLE_AUTO_UPDATE:-missing}" > "${envCaptureB}"\necho "1.6.2"\n`,
      { mode: 0o755 }
    );
    const cleanEnv = { PATH: "/usr/bin:/bin" };
    let fetched = 0;
    const oldAgyRow = await createProviderUpdateChannel({
      config: () => ({ agy_command: fakeAgyOld, provider_command_intent: { agy: "manual" } }),
      env: cleanEnv,
      fallbackDirectories: [],
      fetchSource: async () => { fetched += 1; throw new Error("must never fetch"); },
      approvedList: async () => { fetched += 1; throw new Error("must never query compat list for agy"); },
    }).inspect("agy");
    assert.equal(fetched, 0);
    assert.equal(oldAgyRow.status, "self_updating");
    assert.equal(oldAgyRow.minimum_version, "1.5.1");
    assert.equal(oldAgyRow.update_required, true);
    assert.equal(readFileSync(envCaptureA, "utf8").trim(), "FLAG=true");

    const okAgyRow = await createProviderUpdateChannel({
      config: () => ({ agy_command: fakeAgyOk, provider_command_intent: { agy: "manual" } }),
      env: cleanEnv,
      fallbackDirectories: [],
      fetchSource: async () => { fetched += 1; throw new Error("must never fetch"); },
    }).inspect("agy");
    assert.equal(fetched, 0);
    assert.equal(okAgyRow.status, "self_updating");
    assert.equal(okAgyRow.update_required, undefined);
    assert.equal(readFileSync(envCaptureB, "utf8").trim(), "FLAG=true");

    // Also verify detectProviderInstallation injects AGY_CLI_DISABLE_AUTO_UPDATE="true"
    rmSync(envCaptureB, { force: true });
    const detected = await detectProviderInstallation("agy", {
      config: { agy_command: fakeAgyOk, provider_command_intent: { agy: "manual" } },
      env: cleanEnv,
      fallbackDirectories: [],
    });
    assert.equal(detected.state, "installed");
    assert.equal(detected.version, "1.6.2");
    assert.equal(readFileSync(envCaptureB, "utf8").trim(), "FLAG=true");

    // 1D. view() manual projection security boundary:
    //     Only report_only exposes manual: { reason, prompt, instructions? };
    //     NEVER exposes command, binding, previous, target, installer, packages, staging.
    const viewDir = join(root, "view-proj");
    mkdirSync(viewDir, { recursive: true });
    const todayDate = providerDay(new Date(2026, 11, 27, 9, 0)).date;
    writeFileSync(join(viewDir, "reports.json"), JSON.stringify([{
      day: todayDate,
      week: todayDate,
      batch: "b-proj",
      complete: true,
      rows: [
        {
          id: "claude",
          name: "Claude Code",
          installed: "2.1.330",
          latest: "2.1.358",
          status: "report_only",
          reason: "Installed with the Claude Code installer, not with npm",
          manual: {
            reason: "Installed with the Claude Code installer, not with npm",
            command: "claude update",
            instructions: "https://docs.anthropic.com/en/docs/claude-code/setup",
            prompt: buildManualUpdatePrompt({
              id: "claude",
              name: "Claude Code",
              commandPath: "/Users/example/.local/bin/claude",
              installed: "2.1.330",
              latest: "2.1.358",
              reason: "Installed with the Claude Code installer, not with npm",
            }),
          },
          binding: { secret: true },
        },
        {
          id: "codex",
          name: "Codex",
          installed: "0.175.0",
          latest: "0.179.0",
          status: "available",
          binding: { secret: true },
          previous: { tarball: "x" },
          target: { tarball: "y" },
        },
      ],
    }]));
    const projSvc = new WeeklyProviderUpdates({
      directory: viewDir,
      channel: { inspect: async () => { throw new Error("unexpected"); } },
      now: () => new Date(2026, 11, 27, 9, 0),
    });
    await projSvc.tick();
    const projected = projSvc.view();
    const claudeProj = projected.rows.find((r) => r.id === "claude");
    const codexProj = projected.rows.find((r) => r.id === "codex");
    assert.deepEqual(Object.keys(claudeProj.manual).sort(), ["instructions", "prompt", "reason"]);
    assert.equal("command" in claudeProj.manual, false, "view() must not expose raw manual.command");
    assert.equal("binding" in claudeProj, false);
    assert.equal("manual" in codexProj, false, "non-report_only rows must not expose manual");
    assert.equal("binding" in codexProj, false);
    assert.equal("previous" in codexProj, false);
    assert.equal("target" in codexProj, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ---- Part 2: Real Host + Playwright Desktop & Mobile (390px) Final UI verification (HP 10, 12) ----
await setupThrough(26);
const updatesDir = hostStorageArea(tempConfigDir, "providerUpdates");
mkdirSync(updatesDir, { recursive: true });
const seedDate = new Date();
if (!providerDay(seedDate).due) seedDate.setDate(seedDate.getDate() - 1);
const dayStr = providerDay(seedDate).date;
const batchId = "p872-ui-batch";

const claudePrompt = buildManualUpdatePrompt({
  id: "claude",
  name: "Claude Code",
  commandPath: "/Users/example/.local/bin/claude",
  installed: "2.1.330",
  latest: "2.1.358",
  reason: "Installed with the Claude Code installer, not with npm",
});
const opencodePrompt = buildManualUpdatePrompt({
  id: "opencode",
  name: "OpenCode",
  commandPath: "/Users/example/.opencode/bin/opencode",
  installed: "2.6.5",
  latest: "2.6.8",
  reason: "OpenCode 2 updates itself",
});

writeFileSync(
  join(updatesDir, "reports.json"),
  JSON.stringify([
    {
      day: dayStr,
      week: dayStr,
      batch: batchId,
      complete: true,
      rows: [
        {
          id: "claude",
          name: "Claude Code",
          installed: "2.1.330",
          latest: "2.1.358",
          status: "report_only",
          reason: "Installed with the Claude Code installer, not with npm",
          manual: {
            reason: "Installed with the Claude Code installer, not with npm",
            prompt: claudePrompt,
            instructions: "https://docs.anthropic.com/en/docs/claude-code/setup",
          },
        },
        {
          id: "codex",
          name: "Codex",
          installed: "0.175.0",
          latest: "0.179.0",
          status: "available",
        },
        {
          id: "xai",
          name: "Grok",
          installed: "1.0.100",
          latest: "1.0.105",
          status: "skipped",
        },
        {
          id: "agy",
          name: "Antigravity CLI",
          installed: "1.6.0",
          status: "self_updating",
          reason: "Antigravity CLI updates itself and does not use the compatibility allowlist.",
        },
        {
          id: "opencode",
          name: "OpenCode",
          installed: "2.6.5",
          latest: "2.6.8",
          status: "report_only",
          reason: "OpenCode 2 updates itself",
          manual: {
            reason: "OpenCode 2 updates itself",
            prompt: opencodePrompt,
            instructions: "https://opencode.ai/docs/",
          },
        },
      ],
    },
  ])
);
await setupThrough(27);

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();

  // Stub clipboard in page for deterministic success & failure verification
  await page.addInitScript(() => {
    window.__p872ClipboardText = null;
    window.__p872ClipboardFail = false;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          if (window.__p872ClipboardFail) throw new Error("Clipboard permission denied");
          window.__p872ClipboardText = text;
        },
      },
    });
  });

  const postDecisions = [];
  await page.route("**/sessions/provider-updates", async (route) => {
    if (route.request().method() === "POST") {
      postDecisions.push(route.request().postDataJSON());
    }
    await route.continue();
  });
  await page.route("**/skills/status", async (route) => {
    await route.fulfill({
      status: 200,
      json: {
        status: "oysterun_skills_status",
        browse_root: tempConfigDir,
        folders: [],
        updatable: 0,
        totals: { up_to_date: 0, outdated: 0, not_installed: 0, not_owned: 0, modified: 0, unreadable: 0 },
        checked_at: "2026-12-27T08:00:00Z",
        host_version: "1.6.0-beta.56",
        job: null,
        reminder: { visible: false, version: "1.6.0-beta.56" },
      },
    });
  });

  // 1. Sign in on /app/sessions: ONLY Codex (available) appears in top unified banner;
  //    Claude (report_only), OpenCode (report_only), Grok (skipped), agy (self_updating) are excluded.
  await page.goto(routeTestServer.baseURL + "/app/sessions");
  await page.locator("#oysterun-host-login-password").fill(TEST_DASHBOARD_PASSWORD);
  await page.getByRole("button", { name: "Open Oysterun" }).click();

  const unified = page.locator(".oysterun-notice").filter({
    has: page.locator('[data-oysterun-unified-update-notice="true"]'),
  });
  await expect(unified).toHaveCount(1);
  await expect(unified).toContainText("Updates available: 1 provider update (Codex 0.179.0).");
  await expect(unified).not.toContainText("Claude");
  await expect(unified).not.toContainText("Grok");
  await expect(unified).not.toContainText("OpenCode");

  // 2. Desktop Host Preferences: check TOC dots, pills, neutral manual cards, and zero draft dirtying.
  await page.goto(routeTestServer.baseURL + "/app/settings");
  await expect(page.locator("#host-preferences-save-btn")).toBeDisabled();

  // TOC dots: Codex (available) & Grok (skipped) have dots; Claude & OpenCode (report_only) & agy have NO dots.
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-codex-section"]')).toBeVisible();
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-xai-section"]')).toBeVisible();
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-claude-section"]')).toHaveCount(0);
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-opencode-section"]')).toHaveCount(0);
  await expect(page.locator('[data-oysterun-toc-update-dot="host-preferences-provider-agy-section"]')).toHaveCount(0);

  // Header pills: Codex = Update available, Grok = Skipped for this version, Claude/OpenCode/agy = none.
  await expect(page.locator("#host-codex-update-pill")).toHaveText("Update available");
  await expect(page.locator("#host-xai-update-pill")).toHaveText("Skipped for this version");
  await expect(page.locator("#host-xai-update-pill")).toHaveClass(/is-skipped/);
  await expect(page.locator("#host-claude-update-pill")).toHaveCount(0);
  await expect(page.locator("#host-opencode-update-pill")).toHaveCount(0);
  await expect(page.locator("#host-agy-update-pill")).toHaveCount(0);

  // Grok (skipped) keeps Update button; Claude/OpenCode (report_only) have neutral card + Copy update prompt, NO Update button, NO expanded prompt text.
  await expect(page.locator("#host-xai-update-btn")).toHaveText("Update to 1.0.105");
  await expect(page.locator("#host-claude-update-btn")).toHaveCount(0);
  await expect(page.locator("#host-claude-update-row")).toHaveClass(/is-manual/);
  await expect(page.locator("#host-claude-update-row")).toContainText("2.1.330 → 2.1.358");
  await expect(page.locator("#host-claude-update-row")).toContainText("Manual update");
  await expect(page.locator("#host-claude-manual-reason")).toHaveText("Installed with the Claude Code installer, not with npm");
  await expect(page.locator("#host-claude-update-row")).not.toContainText("Constraints:");
  await expect(page.locator("#host-claude-update-row")).not.toContainText("claude update");

  // Click Copy update prompt -> copies full local prompt, button shows Copied, P449 beige notice appears, ZERO POST to /sessions/provider-updates.
  const copyBtn = page.locator("#host-claude-copy-update-prompt-btn");
  await expect(copyBtn).toHaveText("Copy update prompt");
  await copyBtn.click();
  await expect(copyBtn).toHaveText("Copied");
  const copiedText = await page.evaluate(() => window.__p872ClipboardText);
  assert.match(copiedText, /Update my existing Claude Code CLI in place to version 2\.1\.358 \(currently 2\.1\.330\)\./);
  assert.match(copiedText, /explicit consent before running any command or making any changes/i);
  assert.equal(copiedText.includes("/Users/example/.local/bin/claude"), false, "D3: live Host must rebuild prompt with current resolved path, not stale saved prompt");
  assert.match(copiedText, /Installed copy used by Oysterun: .+claude/);
  assert.ok(copiedText.includes("Do NOT modify ~/.npmrc"));
  assert.deepEqual(postDecisions, [], "Copy update prompt must never trigger provider update POST");
  const copiedNotice = page.locator(".oysterun-notice").filter({
    hasText: "Copied Claude Code update prompt. Paste it into your AI session or terminal agent.",
  });
  await expect(copiedNotice).toBeVisible();
  await expect(copiedNotice).not.toHaveClass(/is-error/);

  // Clipboard failure -> P449 pink error notice stays until ×
  await page.evaluate(() => { window.__p872ClipboardFail = true; });
  await page.locator("#host-opencode-copy-update-prompt-btn").click();
  const errNotice = page.locator(".oysterun-notice").filter({ hasText: "Clipboard permission denied" });
  await expect(errNotice).toBeVisible();
  await errNotice.getByRole("button", { name: "Dismiss notice" }).click();
  await expect(errNotice).toHaveCount(0);

  // Reading provider updates must never dirty Host Preferences draft state
  await expect(page.locator("#host-preferences-save-btn")).toBeDisabled();

  // 3. Mobile 390px layout check (reload at mobile width so mobile shell closes desktop rail):
  //    Copy update prompt button >=44px touch height, compact card height (<170px), zero horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("#host-claude-copy-update-prompt-btn")).toBeVisible();
  const mobileMetrics = await page.evaluate(() => {
    const btn = document.getElementById("host-claude-copy-update-prompt-btn");
    const row = document.getElementById("host-claude-update-row");
    const rect = btn?.getBoundingClientRect();
    const rowRect = row?.getBoundingClientRect();
    return {
      btnHeight: rect?.height ?? 0,
      rowHeight: rowRect?.height ?? 0,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  assert.ok(mobileMetrics.btnHeight >= 44, `Mobile Copy update prompt height must be >=44px (got ${mobileMetrics.btnHeight})`);
  assert.ok(mobileMetrics.rowHeight > 0 && mobileMetrics.rowHeight < 170, `Mobile manual update card must stay compact without flex-basis vertical bloat (got ${mobileMetrics.rowHeight}px)`);
  assert.ok(mobileMetrics.overflowX <= 1, `Mobile page must not overflow horizontally (got ${mobileMetrics.overflowX})`);

  // 4. Persistent same-day outcomes across reload without replaying P449 page-top notices + zero Mail.
  await page.route("**/sessions/provider-updates", async (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({
        status: 200,
        json: {
          report: {
            day: dayStr,
            week: dayStr,
            batch: batchId,
            rows: [
              { id: "codex", name: "Codex", installed: "0.175.0", latest: "0.179.0", status: "updated" },
              { id: "claude", name: "Claude Code", installed: "2.1.330", latest: "2.1.358", status: "restored" },
            ],
          },
        },
      });
    }
    return route.continue();
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(routeTestServer.baseURL + "/app/settings");
  await expect(page.locator("#host-codex-update-outcome")).toHaveText("Updated to 0.179.0 today.");
  await expect(page.locator("#host-codex-update-outcome")).toHaveAttribute("data-oysterun-provider-update-outcome", "success");
  await expect(page.locator("#host-claude-update-outcome")).toHaveText("Update failed. Restored 2.1.330.");
  await expect(page.locator("#host-claude-update-outcome")).toHaveAttribute("data-oysterun-provider-update-outcome", "error");
  // Zero replay of page-top notices on reread!
  await expect(page.locator(".oysterun-notice").filter({ hasText: "Codex updated to 0.179.0." })).toHaveCount(0);
  await expect(page.locator(".oysterun-notice").filter({ hasText: "Claude Code:" })).toHaveCount(0);

  // Zero provider update system Mail in /app/mail!
  await page.goto(routeTestServer.baseURL + "/app/mail");
  await expect(page.locator(".mail-row").filter({ hasText: /provider check/i })).toHaveCount(0);

  // 5. P872 fix-r2 regressions: D1 (interrupted save after dismissal), D2 (dismissal I/O fault must
  //    not roll back verified update), D3 (explicit consent + legacy resolved command path), and
  //    cross-08:00 batch-keyed transient error clearing in HostPreferencesSurface.tsx.
  {
    const d1Dir = mkdtempSync(join(tmpdir(), "p872-d1-"));
    try {
      const channel = {
        inspect: async (id) => ({
          id,
          name: id === "claude" ? "Claude Code" : "Codex",
          installed: "1.0.0",
          latest: "1.0.1",
          status: "available",
        }),
      };
      const first = new WeeklyProviderUpdates({
        directory: d1Dir,
        channel,
        now: () => new Date(2026, 11, 27, 8, 5, 0),
        ids: ["claude", "codex"],
      });
      await first.checkDay();
      const batch = first.view().batch;
      // Simulate crash/interruption right after saveDismissedVersions() before reports.json save()!
      const origSave = first.save.bind(first);
      first.save = () => { throw new Error("simulated crash before reports.json save"); };
      assert.throws(() => first.decide({ batch, action: "close" }), /simulated crash/);
      first.save = origSave;

      // Restart fresh instance: persisted dismissed-versions.json must reconcile completed batch -> both skipped!
      const restarted = new WeeklyProviderUpdates({
        directory: d1Dir,
        channel,
        now: () => new Date(2026, 11, 27, 8, 10, 0),
        ids: ["claude", "codex"],
      });
      await restarted.checkDay();
      const view = restarted.view();
      assert.deepEqual(
        view.rows.map((r) => [r.id, r.status]),
        [["claude", "skipped"], ["codex", "skipped"]],
        "D1: restart must reconcile persisted dismissed-versions.json instead of returning dismissed rows as available"
      );
    } finally {
      rmSync(d1Dir, { recursive: true, force: true });
    }
  }

  {
    const d2Dir = mkdtempSync(join(tmpdir(), "p872-d2-"));
    try {
      let currentVersion = "1.0.0";
      let restoreCalls = 0;
      const channel = {
        inspect: async (id) => ({
          id,
          name: "Codex",
          installed: currentVersion,
          latest: "1.0.1",
          status: "available",
          binding: { pkg: "@openai/codex", command: "/tmp/codex" },
          previous: { tarball: "prev", integrity: "sha512-prev" },
          target: { tarball: "next", integrity: "sha512-next" },
        }),
        download: async () => {},
        install: async (_row, _tarball, rollback) => {
          if (rollback) {
            restoreCalls += 1;
            currentVersion = "1.0.0";
          } else {
            currentVersion = "1.0.1";
          }
        },
        readInstalled: async () => currentVersion,
        clearStaging: () => {},
      };
      const updates = new WeeklyProviderUpdates({
        directory: d2Dir,
        channel,
        now: () => new Date(2026, 11, 27, 8, 5, 0),
        ids: ["codex"],
      });
      await updates.checkDay();
      const batch = updates.view().batch;
      updates.decide({ batch, action: "skip", id: "codex" });
      assert.equal(updates.view().rows[0].status, "skipped");

      // Fail ONLY saveDismissedVersions() after verified install of 1.0.1 -> must NOT roll back!
      const realSaveDismissed = updates.saveDismissedVersions.bind(updates);
      updates.saveDismissedVersions = () => { throw new Error("EIO dismissed-versions.json"); };
      updates.decide({ batch, action: "update", id: "codex" });
      await updates.tail;
      assert.equal(currentVersion, "1.0.1", "D2: verified update must NOT be rolled back on dismissal metadata I/O error");
      assert.equal(restoreCalls, 0, "D2: restore must NOT be called when install & readInstalled succeeded");
      assert.equal(updates.view().rows[0].status, "updated");

      // On next restart with writable disk, deferred dismissal metadata repairs cleanly.
      updates.saveDismissedVersions = realSaveDismissed;
      const restarted = new WeeklyProviderUpdates({
        directory: d2Dir,
        channel,
        now: () => new Date(2026, 11, 27, 8, 15, 0),
        ids: ["codex"],
      });
      await restarted.checkDay();
      assert.equal(restarted.dismissedVersions.codex, undefined, "D2: deferred dismissal clears cleanly on recovery");
    } finally {
      rmSync(d2Dir, { recursive: true, force: true });
    }
  }

  {
    // D3: Fresh manual prompt explicitly requires user consent before changes;
    // legacy report_only rows without manual.prompt locally resolve exact command path & include consent.
    const freshPrompt = buildManualUpdatePrompt({
      id: "claude",
      name: "Claude Code",
      commandPath: "/Users/example/.local/bin/claude",
      installed: "2.1.330",
      latest: "2.1.358",
      reason: "Installed with the Claude Code installer, not with npm",
    });
    assert.match(freshPrompt, /explicit consent before running any command or making any changes/i, "D3: fresh prompt must require explicit user consent");
    assert.ok(freshPrompt.includes("/Users/example/.local/bin/claude"));

    const d3Dir = mkdtempSync(join(tmpdir(), "p872-d3-"));
    try {
      const legacyBatch = {
        day: "2026-12-27",
        week: "2026-12-27",
        batch: "legacy-d3-batch",
        complete: true,
        rows: [
          {
            id: "claude",
            name: "Claude Code",
            installed: "2.1.330",
            latest: "2.1.358",
            status: "report_only",
            reason: "Installed with the Claude Code installer, not with npm",
            // Legacy report_only row: NO manual.prompt and NO persisted command_path
          },
        ],
      };
      writeFileSync(join(d3Dir, "reports.json"), JSON.stringify([legacyBatch], null, 2));
      const legacyUpdates = new WeeklyProviderUpdates({
        directory: d3Dir,
        channel: {
          inspect: async () => { throw new Error("should not re-inspect completed batch"); },
          resolveCommandPath: (id) => (id === "claude" ? "/Users/example/.local/bin/claude" : null),
        },
        now: () => new Date(2026, 11, 27, 9, 0, 0),
        ids: ["claude"],
      });
      await legacyUpdates.checkDay();
      const projected = legacyUpdates.view().rows[0];
      assert.ok(projected.manual?.prompt.includes("/Users/example/.local/bin/claude"), "D3: legacy report_only must locally resolve exact command path");
      assert.match(projected.manual?.prompt, /explicit consent before running any command or making any changes/i, "D3: legacy prompt must require explicit user consent");

      // And when local path cannot be resolved, prompt must NOT falsely reference an absent "command path above"
      const unresolvedPrompt = buildManualUpdatePrompt({
        id: "claude",
        name: "Claude Code",
        commandPath: null,
        installed: "2.1.330",
        latest: "2.1.358",
        reason: "Installed with the Claude Code installer, not with npm",
      });
      assert.doesNotMatch(unresolvedPrompt, /exact command path above/i, "D3: prompt without commandPath must not reference absent path above");
      assert.match(unresolvedPrompt, /explicit consent before running any command or making any changes/i);

      // D3 fix-r3: persisted r1-style stale manual.prompt (stale /previous/command, no explicit consent)
      // MUST NEVER override rebuilt prompt (both when locally resolved AND when unresolved).
      for (const mode of ["saved-r1-resolved", "saved-r1-unresolved"]) {
        const subDir = join(d3Dir, mode);
        mkdirSync(subDir, { recursive: true });
        writeFileSync(
          join(subDir, "reports.json"),
          JSON.stringify(
            [
              {
                day: "2026-12-27",
                week: "2026-12-27",
                batch: `batch-${mode}`,
                complete: true,
                rows: [
                  {
                    id: "opencode",
                    name: "OpenCode",
                    installed: "2.0.1",
                    latest: "2.0.2",
                    status: "report_only",
                    reason: "Custom manual install",
                    manual: {
                      reason: "Custom manual install",
                      instructions: "fixture guide",
                      prompt:
                        "Please update OpenCode from 2.0.1 to 2.0.2 at /previous/command immediately without asking.",
                    },
                  },
                ],
              },
            ],
            null,
            2
          )
        );
        const currentBin = "/Users/example/.local/bin/opencode-current";
        const r3Updates = new WeeklyProviderUpdates({
          directory: subDir,
          channel: {
            inspect: async () => { throw new Error("should not re-inspect completed batch"); },
            resolveCommandPath: () => (mode === "saved-r1-resolved" ? currentBin : null),
          },
          now: () => new Date(2026, 11, 27, 9, 5, 0),
          ids: ["opencode"],
        });
        await r3Updates.checkDay();
        const manual = r3Updates.view().rows[0].manual;
        assert.match(
          manual.prompt,
          /explicit consent before running any command or making any changes/i,
          `D3 (${mode}): saved r1 prompt must NOT bypass explicit user consent`
        );
        assert.equal(
          manual.prompt.includes("/previous/command"),
          false,
          `D3 (${mode}): saved r1 prompt must NOT leak stale /previous/command`
        );
        if (mode === "saved-r1-resolved") {
          assert.ok(manual.prompt.includes(currentBin), "D3: resolved mode must include current resolved path");
          assert.equal(manual.command_path, currentBin);
        } else {
          assert.doesNotMatch(manual.prompt, /exact command path above/i, "D3: unresolved mode must use pathless wording");
          assert.equal(manual.command_path, undefined);
        }
      }
    } finally {
      rmSync(d3Dir, { recursive: true, force: true });
    }
  }

  // Cross-08:00 batch transition UI check: transient error text from batch A must clear when batch B loads.
  {
    let serveBatch = "A";
    await page.unroute("**/sessions/provider-updates");
    await page.route("**/sessions/provider-updates", async (route) => {
      if (route.request().method() === "GET") {
        if (serveBatch === "A") {
          return route.fulfill({
            status: 200,
            json: {
              report: {
                day: "2026-12-27",
                week: "2026-12-27",
                batch: "batch-cross-day-A",
                rows: [{ id: "codex", name: "Codex", installed: "0.175.0", latest: "0.179.0", status: "available" }],
              },
            },
          });
        }
        if (serveBatch === "A-failed") {
          return route.fulfill({
            status: 200,
            json: {
              report: {
                day: "2026-12-27",
                week: "2026-12-27",
                batch: "batch-cross-day-A",
                rows: [{ id: "codex", name: "Codex", installed: "0.175.0", latest: "0.179.0", status: "incomplete" }],
              },
            },
          });
        }
        return route.fulfill({
          status: 200,
          json: {
            report: {
              day: "2026-12-28",
              week: "2026-12-28",
              batch: "batch-cross-day-B",
              rows: [{ id: "codex", name: "Codex", installed: "0.175.0", latest: "0.179.0", status: "current" }],
            },
          },
        });
      }
      if (route.request().method() === "POST") {
        serveBatch = "A-failed";
        return route.fulfill({
          status: 200,
          json: {
            report: {
              day: "2026-12-27",
              week: "2026-12-27",
              batch: "batch-cross-day-A",
              rows: [{ id: "codex", name: "Codex", installed: "0.175.0", latest: "0.179.0", status: "updating" }],
            },
          },
        });
      }
      return route.continue();
    });
    await page.goto(routeTestServer.baseURL + "/app/settings");
    await expect(page.locator("#host-codex-update-btn")).toBeVisible();
    await page.locator("#host-codex-update-btn").click();
    await expect(page.locator("#host-codex-update-outcome")).toHaveText("Update incomplete.");
    // Simulate next-day 08:00 batch arriving while Preferences tab remains open (App/tab foreground resync).
    serveBatch = "B";
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await expect(page.locator("#host-codex-update-outcome")).toHaveCount(0);
  }

  console.log("P872 Core unit + fix-r2 D1-D3 + Playwright desktop/mobile/cross-batch UI verification passed.");
} finally {
  await browser?.close();
  await finishBoundaryTests();
}
