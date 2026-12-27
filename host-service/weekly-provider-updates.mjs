import { createHash, randomUUID } from "node:crypto";
import { readFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { writeAtomicJsonFile } from "./atomic-file.mjs";
import { buildManualUpdatePrompt, providerUpdateCatalog } from "./provider-update-channel.mjs";

const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

function formatLocalDate(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function compareVersions(a, b) {
  const left = String(a).split(".").map(Number);
  const right = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

// P872: local daily 08:00 check window.
export function providerDay(now) {
  const start = new Date(now);
  start.setHours(8, 0, 0, 0);
  return { date: formatLocalDate(start), due: start.getTime() <= now.getTime() };
}

// Retained for backward-compatible callers/fixtures; active scheduling uses providerDay().
export function providerWeek(now) {
  const start = new Date(now);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  start.setHours(8, 0, 0, 0);
  return { date: formatLocalDate(start), due: start.getTime() <= now.getTime() };
}

function activeWindowDate(now) {
  const today = providerDay(now);
  if (today.due) return today.date;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  return providerDay(yesterday).date;
}

function reportDate(report) {
  return report?.day || report?.week || null;
}

// Single consistent active-batch selection across checkDay(), current(), view(), and decide():
// always resolve the latest record matching the target date (eliminating find() vs at(-1) drift).
function findLatestReportForDate(reports, date) {
  if (!Array.isArray(reports) || !date) return null;
  for (let i = reports.length - 1; i >= 0; i -= 1) {
    if (reportDate(reports[i]) === date) return reports[i];
  }
  return null;
}

function projectManualUpdate(row, resolveCommandPath = null) {
  if (!row || row.status !== "report_only" || !row.latest) return null;
  const reason = row.manual?.reason || row.reason || "Oysterun cannot update this installation in place.";
  const instructions = row.manual?.instructions || undefined;
  // P872 D3: always rebuild projected manual.prompt from structured fields using the
  // locally resolved current command path so an older persisted manual.prompt can never
  // bypass explicit user consent or leak a stale command path.
  const commandPath =
    typeof resolveCommandPath === "function"
      ? (resolveCommandPath(row.id) || null)
      : (row.command_path || row.manual?.command_path || null);
  const prompt = buildManualUpdatePrompt({
    id: row.id,
    name: row.name,
    commandPath,
    installed: row.installed,
    latest: row.latest,
    reason,
    instructions: instructions || null,
  });
  return {
    reason,
    prompt,
    ...(commandPath ? { command_path: commandPath } : {}),
    ...(instructions ? { instructions } : {}),
  };
}

function normalizeDismissedVersions(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw.versions && typeof raw.versions === "object" && !Array.isArray(raw.versions) ? raw.versions : raw)
    : {};
  const out = {};
  for (const [id, value] of Object.entries(source)) {
    if (typeof value === "string" && STABLE_VERSION.test(value)) out[id] = value;
  }
  return out;
}

const undecided = row => ["available", "busy"].includes(row.status);
// P807 Q3 / P872: dismissing the banner marks pending rows as "skipped" for this version,
// while Host Preferences keeps the manual Update button available for skipped rows too.
const updatable = row => ["available", "busy", "skipped"].includes(row.status);
function reject(status, message) { throw Object.assign(new Error(message), { status }); }

// A PID can be reused after a reboot, and a killed npm may still be a zombie.
function liveInstallerStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const result = execFileSync("/bin/ps", ["-p", String(pid), "-o", "stat=", "-o", "lstart="],
      { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    const match = /^(\S+)\s+(.+)$/.exec(result);
    return match && !match[1].startsWith("Z") ? match[2] : null;
  } catch (error) {
    if (error.status === 1) return null;
    throw error;
  }
}

// One owner in the Host process. Each decision is durably claimed before yielding to another request.
// P872 (Owner 2026-12-26/27): daily 08:00 local checks, persistent per-provider dismissedVersions,
// and zero user-facing system Mail or Mail-triggered push for provider updates.
export class WeeklyProviderUpdates {
  constructor({ directory, channel, withIdleSessions, now = () => new Date(), ids = Object.keys(providerUpdateCatalog) }) {
    this.directory = directory;
    this.channel = channel;
    // P807 Q2: cross-session/scheduler idle blocking is optional and no longer wired by Host server;
    // when omitted, updates run immediately guarded only by the per-provider re-entrancy lock.
    this.withIdleSessions = withIdleSessions || (async operation => { await operation(); return true; });
    this.now = now;
    this.ids = ids;
    this.file = join(directory, "reports.json");
    this.dismissedFile = join(directory, "dismissed-versions.json");
    this.reports = null;
    this.dismissedVersions = {};
    this.tail = Promise.resolve();
    this.updatingProviders = new Set();
  }

  save() { writeAtomicJsonFile(this.file, this.reports); }

  saveDismissedVersions() {
    writeAtomicJsonFile(this.dismissedFile, { schema: 1, versions: this.dismissedVersions });
  }

  loadDismissedVersions() {
    try {
      this.dismissedVersions = normalizeDismissedVersions(JSON.parse(readFileSync(this.dismissedFile, "utf8")));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.dismissedVersions = {};
    }
  }

  rememberDismissed(id, version) {
    if (!id || !STABLE_VERSION.test(version || "")) return false;
    const existing = this.dismissedVersions[id];
    if (existing && compareVersions(version, existing) <= 0) return false;
    this.dismissedVersions[id] = version;
    return true;
  }

  clearDismissedIfCaughtUp(id, version) {
    const dismissed = this.dismissedVersions[id];
    if (!dismissed || !STABLE_VERSION.test(version || "")) return false;
    if (compareVersions(version, dismissed) >= 0) {
      delete this.dismissedVersions[id];
      return true;
    }
    return false;
  }

  // P872 D2: separate dismissal metadata persistence from verified install/recovery
  // outcome handling so an I/O error writing dismissed-versions.json never triggers
  // an unnecessary rollback of an already-verified update; metadata repair retries
  // automatically on next check/recovery.
  tryClearDismissedAfterUpdate(id, version) {
    const previous = this.dismissedVersions[id];
    if (!this.clearDismissedIfCaughtUp(id, version)) return true;
    try {
      this.saveDismissedVersions();
      return true;
    } catch (error) {
      if (previous) this.dismissedVersions[id] = previous;
      console.warn("Daily provider dismissal metadata cleanup deferred:", error?.message || String(error));
      return false;
    }
  }

  applyDismissedState(row) {
    if (!row || !row.id) return;
    // Step 1: if local installed version has caught up to or passed the dismissed version,
    // clear the stale dismissal first and continue evaluating any higher approved version V2.
    this.tryClearDismissedAfterUpdate(row.id, row.installed);
    const dismissed = this.dismissedVersions[row.id];
    if (!dismissed || row.status !== "available" || !STABLE_VERSION.test(row.latest || "")) return;
    // Step 2: keep the same or lower candidate skipped; only strictly newer V2 > V1 re-prompts.
    if (compareVersions(row.latest, dismissed) <= 0) {
      row.status = "skipped";
    }
  }

  // P872 D1 & D2: reconcile persisted dismissed-versions.json against loaded reports
  // on startup/recovery so an interrupted write between saveDismissedVersions() and
  // save() never revives dismissed rows as "available", and any deferred dismissal
  // clear after an already-verified "updated" row repairs cleanly on restart.
  reconcilePersistedDismissals() {
    let reportChanged = false;
    for (const report of this.reports || []) {
      for (const row of report?.rows || []) {
        if (row.status === "updated" && STABLE_VERSION.test(row.latest || "")) {
          this.tryClearDismissedAfterUpdate(row.id, row.latest);
          continue;
        }
        if (undecided(row) && STABLE_VERSION.test(row.latest || "")) {
          const dismissed = this.dismissedVersions[row.id];
          if (dismissed && compareVersions(row.latest, dismissed) <= 0) {
            row.status = "skipped";
            reportChanged = true;
          }
        }
      }
    }
    if (reportChanged) this.save();
  }

  recordInstaller(row, pid) {
    row.installer = { pid, start: liveInstallerStart(pid) };
    this.save();
  }

  async restore(row, scratch) {
    const previous = join(scratch, "previous.tgz");
    try {
      // After a restart, check the saved package again before handing it to npm.
      let verified = false;
      try {
        verified = "sha512-" + createHash("sha512").update(readFileSync(previous)).digest("base64") === row.previous.integrity;
      } catch {}
      if (!verified) {
        rmSync(previous, { force: true });
        await this.channel.download(row.previous, previous);
      }
      await this.channel.install(row, previous, true, pid => this.recordInstaller(row, pid));
      return await this.channel.readInstalled(row) === row.installed ? "restored" : "restore_failed";
    } catch { return "restore_failed"; }
  }

  async recover() {
    for (const report of this.reports) {
      for (const row of report.rows.filter(row => row.status === "updating")) {
        // npm can outlive its Host. Wait for its result before reconciling.
        if (row.installer?.start && liveInstallerStart(row.installer.pid) === row.installer.start) return false;
        const accepted = await this.withIdleSessions(async () => {
          let actual;
          try { actual = await this.channel.readInstalled(row); } catch {}
          if (actual === row.latest) {
            row.status = "updated";
          } else if (actual === row.installed) {
            row.status = "incomplete";
          } else {
            const scratch = /^packages-[a-zA-Z0-9]{6}$/.test(row.packages || "")
              ? join(this.directory, row.packages) : mkdtempSync(join(this.directory, "packages-"));
            row.status = await this.restore(row, scratch);
          }
          if (row.status !== "restore_failed") this.channel.clearStaging?.(row);
          delete row.installer;
          delete row.packages;
          delete row.staging;
          delete row.stagingKey;
          this.save();
          if (row.status === "updated") {
            this.tryClearDismissedAfterUpdate(row.id, row.latest);
          }
        });
        if (!accepted) return false;
      }
    }
    this.reconcilePersistedDismissals();
    // This private directory contains only this updater's downloads. Also reap
    // older journals' unlabelled directories and a crash just after save().
    try {
      for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
        if (entry.isDirectory() && /^packages-[a-zA-Z0-9]{6}$/.test(entry.name))
          rmSync(join(this.directory, entry.name), { recursive: true, force: true });
      }
    } catch (err) { if (err.code !== "ENOENT") throw err; }
    return true;
  }

  tick() {
    if (this.check) return this.check;
    this.check = this.checkDay().finally(() => { this.check = null; });
    return this.check;
  }

  async checkDay() {
    if (!this.recovered) {
      try { this.reports = JSON.parse(readFileSync(this.file, "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw error; this.reports = []; }
      this.loadDismissedVersions();
      if (!await this.recover()) return;
      this.recovered = true;
    }
    const day = providerDay(this.now());
    if (!day.due) return;
    let report = findLatestReportForDate(this.reports, day.date);
    if (!report) {
      report = { day: day.date, week: day.date, batch: randomUUID(), complete: false, rows: [] };
      this.reports.push(report);
      this.save();
    }
    if (report.complete) return;
    for (const id of this.ids) {
      if (report.rows.some(row => row.id === id)) continue;
      let row;
      try { row = await this.channel.inspect(id); }
      catch { row = { id, name: providerUpdateCatalog[id]?.name || id, status: "check_failed", reason: "Provider check failed" }; }
      this.applyDismissedState(row);
      report.rows.push(row);
      this.save();
    }
    report.complete = true;
    this.save();
  }

  start() {
    const tick = () => this.tick().catch(error => console.warn("Daily provider check:", error.message));
    tick();
    this.timer = setInterval(tick, 60000);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); }

  current() {
    if (!this.recovered) return null;
    const date = activeWindowDate(this.now());
    const report = findLatestReportForDate(this.reports, date);
    return report?.complete ? report : null;
  }

  view() {
    const report = this.current();
    if (!report) return null;
    const date = reportDate(report);
    return {
      day: date,
      week: date,
      batch: report.batch,
      rows: report.rows.map(row => {
        const projected = {
          id: row.id,
          name: row.name,
          installed: row.installed,
          latest: row.latest,
          status: row.status,
          reason: row.reason,
        };
        const manual = projectManualUpdate(row, this.channel?.resolveCommandPath);
        if (manual) projected.manual = manual;
        return projected;
      }),
    };
  }

  decide(input) {
    if (!input || typeof input !== "object" || !["close", "update", "skip"].includes(input.action))
      reject(400, "Invalid provider update decision");
    const close = input.action === "close";
    const keys = close ? ["batch", "action"] : ["batch", "action", "id"];
    if (Object.keys(input).length !== keys.length || !keys.every(key => Object.hasOwn(input, key)))
      reject(400, "Unexpected provider update parameters");
    const report = this.current();
    if (!report || report.batch !== input.batch) reject(409, "This provider update batch has expired");
    const rows = close ? report.rows : report.rows.filter(row => row.id === input.id);
    if (!close && !rows.length) reject(400, "Unknown provider update row");
    const eligible = input.action === "update" ? updatable : undecided;
    let dismissedChanged = false;
    let reportChanged = false;
    for (const row of rows.filter(eligible)) {
      const providerKey = `${report.batch}:${row.id}`;
      if (input.action === "update" && this.updatingProviders.has(providerKey)) continue;
      row.status = input.action === "update" ? "updating" : "skipped";
      reportChanged = true;
      if (row.status === "skipped") {
        if (this.rememberDismissed(row.id, row.latest)) dismissedChanged = true;
      } else if (row.status === "updating") {
        this.updatingProviders.add(providerKey);
        this.save();
        this.tail = this.tail.then(() => this.update(report, row)).catch(error => {
          row.status = "incomplete";
          this.save();
          console.warn("Daily provider update interrupted:", error.message);
        });
      }
    }
    if (dismissedChanged) this.saveDismissedVersions();
    if (reportChanged) this.save();
    return this.view();
  }

  async update(report, row) {
    let scratch;
    try {
      const fresh = await this.channel.inspect(row.id);
      if (this.current() !== report || fresh.status !== "available" || fresh.installed !== row.installed ||
          fresh.latest !== row.latest || !["binding", "previous", "target"].every(key => isDeepStrictEqual(fresh[key], row[key]))) {
        row.status = "changed";
        return;
      }
      mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      scratch = mkdtempSync(join(this.directory, "packages-"));
      const previous = join(scratch, "previous.tgz");
      const target = join(scratch, "target.tgz");
      await this.channel.download(row.previous, previous);
      await this.channel.download(row.target, target);
      const accepted = await this.withIdleSessions(async () => {
        if (this.current() !== report || await this.channel.readInstalled(row) !== row.installed) {
          row.status = "changed";
          return;
        }
        try {
          row.packages = basename(scratch);
          row.staging = this.channel.unusedStaging?.(row);
          row.stagingKey = randomUUID();
          this.save();
          await this.channel.install(row, target, false, pid => this.recordInstaller(row, pid));
          if (await this.channel.readInstalled(row) !== row.latest) throw Error("Target version mismatch");
          row.status = "updated";
        } catch {
          row.status = await this.restore(row, scratch);
        }
        if (row.status === "updated") {
          this.tryClearDismissedAfterUpdate(row.id, row.latest);
        }
      });
      if (!accepted) row.status = "busy";
    } catch { row.status = "incomplete"; }
    finally {
      this.updatingProviders.delete(`${report.batch}:${row.id}`);
      if (["restored", "updated"].includes(row.status)) this.channel.clearStaging?.(row);
      delete row.installer;
      delete row.packages;
      delete row.staging;
      delete row.stagingKey;
      this.save();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }
}
