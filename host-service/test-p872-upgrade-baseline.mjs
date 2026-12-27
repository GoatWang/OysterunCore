// P872 frozen before/after upgrade baseline test:
// Captures legacy weekly-batch & pending-mail upgrade fixtures (multi-batch drift,
// pending mail, failed update preservation, cross-day catch-up, empty-rows close,
// and agy local-only boundary). Frozen before modifying any scheduler/update source.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WeeklyProviderUpdates } from "./weekly-provider-updates.mjs";
import { createProviderUpdateChannel } from "./provider-update-channel.mjs";

const observed = {};

// 1. Legacy multi-batch same-date drift (complete entry followed by incomplete entry)
{
  const dir = mkdtempSync(join(tmpdir(), "p872-upgrade-1-"));
  try {
    writeFileSync(join(dir, "reports.json"), JSON.stringify([
      {
        week: "2026-12-21",
        batch: "b-first",
        complete: true,
        mail: "sent",
        rows: [{ id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0", status: "available" }],
      },
      {
        week: "2026-12-21",
        batch: "b-second",
        complete: false,
        mail: "pending",
        rows: [],
      },
    ]));
    const u = new WeeklyProviderUpdates({
      directory: dir,
      now: () => new Date(2026, 11, 21, 9, 0),
      ids: ["codex"],
      channel: {
        inspect: async () => ({ id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0", status: "available" }),
      },
    });
    await u.tick();
    const view = u.view();
    observed.case1_multibatch = {
      view_batch: view?.batch || null,
      view_rows: view?.rows?.length ?? null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 2. Legacy pending mail + failed/restored update row on startup (must NEVER send Mail)
{
  const dir = mkdtempSync(join(tmpdir(), "p872-upgrade-2-"));
  let mailCalls = 0;
  try {
    writeFileSync(join(dir, "reports.json"), JSON.stringify([
      {
        week: "2026-12-14",
        batch: "b-legacy-mail",
        complete: true,
        mail: "pending",
        rows: [{ id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0", status: "restored" }],
      },
    ]));
    const u = new WeeklyProviderUpdates({
      directory: dir,
      now: () => new Date(2026, 11, 21, 7, 30),
      ids: ["codex"],
      channel: {
        inspect: async () => ({ id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0", status: "current" }),
      },
      sendReport: () => { mailCalls += 1; },
    });
    await u.tick();
    const saved = JSON.parse(readFileSync(join(dir, "reports.json"), "utf8"));
    observed.case2_pending_mail = {
      mail_calls: mailCalls,
      legacy_mail_field: saved[0]?.mail ?? null,
      legacy_row_status: saved[0]?.rows?.[0]?.status ?? null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 3. Cross-day daily check, versioned skip persistence, and offline 3-day single catch-up
{
  const dir = mkdtempSync(join(tmpdir(), "p872-upgrade-3-"));
  let inspectCount = 0;
  let now = new Date(2026, 11, 21, 8, 5); // Mon 08:05
  try {
    const u = new WeeklyProviderUpdates({
      directory: dir,
      now: () => now,
      ids: ["codex"],
      channel: {
        inspect: async () => {
          inspectCount += 1;
          return { id: "codex", name: "Codex", installed: "1.0.0", latest: "1.1.0", status: "available" };
        },
      },
    });
    await u.tick();
    const monBatch = u.view()?.batch || null;
    u.decide({ batch: monBatch, action: "close" });

    // Next day Tue 08:05 -> new daily batch, same V1 stays skipped
    now = new Date(2026, 11, 22, 8, 5);
    await u.tick();
    const tueView = u.view();

    // Offline 3 days -> Fri 10:00 -> single catch-up for Fri only
    now = new Date(2026, 11, 25, 10, 0);
    await u.tick();
    const friView = u.view();
    const savedReports = JSON.parse(readFileSync(join(dir, "reports.json"), "utf8"));
    observed.case3_cross_day = {
      inspect_count: inspectCount,
      mon_batch_equals_tue: monBatch === tueView?.batch,
      tue_date: tueView?.day || tueView?.week || null,
      tue_status: tueView?.rows?.[0]?.status ?? null,
      fri_date: friView?.day || friView?.week || null,
      total_reports_created: savedReports.length,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 4. Empty rows active batch close must succeed cleanly
{
  const dir = mkdtempSync(join(tmpdir(), "p872-upgrade-4-"));
  try {
    writeFileSync(join(dir, "reports.json"), JSON.stringify([
      { week: "2026-12-21", day: "2026-12-21", batch: "b-empty", complete: true, rows: [] },
    ]));
    const u = new WeeklyProviderUpdates({
      directory: dir,
      now: () => new Date(2026, 11, 21, 9, 0),
      ids: [],
      channel: { inspect: async () => { throw new Error("unexpected"); } },
    });
    await u.tick();
    let closeOk = false;
    let closeError = null;
    try {
      u.decide({ batch: "b-empty", action: "close" });
      closeOk = true;
    } catch (err) {
      closeError = `${err.status || "err"}:${err.message}`;
    }
    observed.case4_empty_close = { close_ok: closeOk, close_error: closeError };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// 5. agy inspect must NOT fetch Google changelog and must pass AGY_CLI_DISABLE_AUTO_UPDATE=true
{
  const dir = mkdtempSync(join(tmpdir(), "p872-upgrade-5-"));
  const envLog = join(dir, "agy-env.txt");
  const fakeBin = join(dir, "agy");
  writeFileSync(
    fakeBin,
    `#!/bin/sh\necho "AGY_CLI_DISABLE_AUTO_UPDATE=\${AGY_CLI_DISABLE_AUTO_UPDATE:-unset}" > "${envLog}"\necho "1.6.0"\n`,
    { mode: 0o755 }
  );
  const fetchedUrls = [];
  try {
    const channel = createProviderUpdateChannel({
      config: () => ({ agy_command: fakeBin, provider_command_intent: { agy: "manual" } }),
      fetchSource: async (url) => {
        fetchedUrls.push(String(url));
        return { text: async () => "rel-cli-1.7.0", json: async () => ({}) };
      },
      approvedList: async () => ({ list: { providers: { agy: ["1.7.0"] } } }),
    });
    const row = await channel.inspect("agy");
    observed.case5_agy = {
      fetched_urls: fetchedUrls,
      env_capture: readFileSync(envLog, "utf8").trim(),
      status: row.status,
      reason: row.reason ?? null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log("P872_UPGRADE_BASELINE=" + JSON.stringify(observed));

// Assertions for the P872 target contract:
assert.ok(observed.case1_multibatch.view_batch, "multi-batch same-date must resolve an active complete batch consistently");
assert.equal(observed.case1_multibatch.view_rows, 1);
assert.equal(observed.case2_pending_mail.mail_calls, 0, "legacy pending mail must never be sent");
assert.equal(observed.case2_pending_mail.legacy_row_status, "restored");
assert.equal(observed.case3_cross_day.mon_batch_equals_tue, false, "Tue 08:05 must create a new daily batch");
assert.equal(observed.case3_cross_day.tue_date, "2026-12-22");
assert.equal(observed.case3_cross_day.tue_status, "skipped", "dismissed V1 must remain skipped on next day");
assert.equal(observed.case3_cross_day.fri_date, "2026-12-25");
assert.equal(observed.case3_cross_day.total_reports_created, 3, "Mon + Tue + single Fri catch-up (not 5)");
assert.equal(observed.case3_cross_day.inspect_count, 3);
assert.equal(observed.case4_empty_close.close_ok, true, "empty-rows close must succeed");
assert.deepEqual(observed.case5_agy.fetched_urls, [], "agy must never fetch Google changelog");
assert.equal(observed.case5_agy.env_capture, "AGY_CLI_DISABLE_AUTO_UPDATE=true");
assert.equal(observed.case5_agy.status, "self_updating");
