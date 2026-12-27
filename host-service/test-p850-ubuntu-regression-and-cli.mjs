#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hashDashboardPassword } from "./dashboard-password.mjs";
import { parseSetupInputSnapshot } from "./setup-input-file.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

function makeTempLocalOnlyConfigDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oysterun-p850-local-"));
  const browseRoot = path.join(dir, "agents");
  fs.mkdirSync(browseRoot, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify(
      {
        display_name: "p850-local-host",
        port: 18850,
        site_port: 18851,
        default_browse_path: browseRoot,
        dashboard_password_hash: hashDashboardPassword("p850-test-password"),
        managed_tunnel_enabled: false,
        daily_telemetry_enabled: true,
        daily_telemetry_consent_recorded_at: "2026-12-19T00:00:00.000Z",
      },
      null,
      2
    ) + "\n",
    "utf8"
  );
  return dir;
}

test("P850 Issue 1 & CLI --help: read-only help reflects local-first, mandatory binding, and bare oysterun accepts Local-only Host with /app/sessions", () => {
  for (const args of [["--help"], ["setup", "--help"], ["show-qr", "--help"]]) {
    const res = spawnSync(process.execPath, [path.join(repoRoot, "bin/oysterun.mjs"), ...args], {
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    });
    assert.equal(res.status, 0, `oysterun ${args.join(" ")} must exit 0: ${res.stderr}`);
  }

  const rootHelp = spawnSync(process.execPath, [path.join(repoRoot, "bin/oysterun.mjs"), "--help"], {
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.match(rootHelp.stdout, /Local-first setup/u);
  assert.match(rootHelp.stdout, /--setup-input-file/u);
  assert.match(rootHelp.stdout, /ssh -L/u);
  assert.match(rootHelp.stdout, /Apple or Google/u);
  assert.doesNotMatch(rootHelp.stdout, /14-day|30-day grace/iu);

  // Bare `oysterun` against a configured Local-only Host (no managed_endpoint / no device_id)
  // must print configured status cleanly with /app/sessions and ZERO QR prompts.
  const cfgDir = makeTempLocalOnlyConfigDir();
  try {
    const localRes = spawnSync(process.execPath, [path.join(repoRoot, "bin/oysterun.mjs")], {
      encoding: "utf8",
      env: {
        ...process.env,
        OYSTERUN_CONFIG_DIR: cfgDir,
        SSH_CONNECTION: "198.51.100.10 50000 198.51.100.20 22",
      },
    });
    assert.equal(localRes.status, 0, `bare oysterun on Local-only Host failed: ${localRes.stderr}`);
    assert.match(localRes.stdout, /Local:\s+http:\/\/localhost:18850\/app\/sessions/u);
    assert.match(localRes.stdout, /Mode:\s+Local only/u);
    assert.match(localRes.stdout, /ssh -L 18850:localhost:18850/u);
    assert.doesNotMatch(localRes.stdout, /oysterun show-qr/u);
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }

  // Entry URL uses /app/sessions across setup, onboard, and start_oysterun.sh
  assert.match(readRepoFile("host-service/setup.mjs"), /\$\{hostUrl\}\/app\/sessions/u);
  assert.match(readRepoFile("host-service/onboard.mjs"), /\$\{config\.managed_endpoint\}\/app\/sessions/u);
  assert.match(readRepoFile("tool_scripts/start_oysterun.sh"), /\$\{HOST_URL\}\/app\/sessions/u);
});

test("P850 Issue 2: non-interactive missing-TTY errors clearly guide to ssh -t and --setup-input-file without misleading folder ownership hint", () => {
  const emptyConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "oysterun-p850-empty-"));
  try {
    assert.throws(
      () => parseSetupInputSnapshot(Buffer.from(""), { configDir: emptyConfigDir }),
      (err) => {
        assert.match(err.message, /No interactive terminal \(TTY\) detected\./u);
        assert.match(
          err.message,
          /Missing onboarding inputs:.*Resume the same command from a terminal or with --setup-input-file/su
        );
        assert.match(err.message, /ssh -t/u);
        return true;
      }
    );
  } finally {
    fs.rmSync(emptyConfigDir, { recursive: true, force: true });
  }

  const installSh = readRepoFile("static/site_source/downloads/install.sh");
  assert.match(installSh, /onboarding_input_failed=true/u);
  assert.match(installSh, /chmod 600 \/tmp\/oysterun-setup\.env/u);
  assert.match(installSh, /daily_telemetry_enabled=true/u);
  // Real staging/ownership errors still retain the ownership inspection hint.
  assert.match(installSh, /Next \(inspect target ownership\):/u);
});

test("P850 Issue 3: Local-only Host emits ZERO QR codes via --show-qr --if-remote-ready and service start helper", () => {
  const cfgDir = makeTempLocalOnlyConfigDir();
  try {
    const quietRes = spawnSync(
      process.execPath,
      [path.join(repoRoot, "host-service/setup.mjs"), "--show-qr", "--if-remote-ready"],
      {
        encoding: "utf8",
        env: { ...process.env, OYSTERUN_CONFIG_DIR: cfgDir },
      }
    );
    assert.equal(quietRes.status, 0, `expected exit 0 for --show-qr --if-remote-ready: ${quietRes.stderr}`);
    assert.equal(quietRes.stdout, "", "Local-only --show-qr --if-remote-ready must emit zero stdout");
    assert.equal(quietRes.stderr, "", "Local-only --show-qr --if-remote-ready must emit zero stderr");

    const explicitRes = spawnSync(
      process.execPath,
      [path.join(repoRoot, "host-service/setup.mjs"), "--show-qr"],
      {
        encoding: "utf8",
        env: { ...process.env, OYSTERUN_CONFIG_DIR: cfgDir },
      }
    );
    assert.notEqual(explicitRes.status, 0, "explicit --show-qr on Local-only Host must fail closed");
    assert.doesNotMatch(explicitRes.stdout, /█|▄|▀/u, "must never print QR blocks when Local only");
  } finally {
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }

  const releaseService = readRepoFile("tool_scripts/oysterun_release_service.sh");
  assert.match(releaseService, /host-service\/setup\.mjs --show-qr --if-remote-ready/u);
});

test("P850 Issue 4 & 3-Question Provider/Node/npm/PATH Gate: zero npm config/PATH pollution and accurate 5-provider guidance", () => {
  const installSh = readRepoFile("static/site_source/downloads/install.sh");
  const setupMjs = readRepoFile("host-service/setup.mjs");
  const hostInstallJson = readRepoFile("static/site_source/manifests/host_install.json");

  for (const [label, text] of [
    ["install.sh", installSh],
    ["setup.mjs", setupMjs],
    ["host_install.json", hostInstallJson],
  ]) {
    assert.doesNotMatch(text, /npm config set/u, `${label} must never run npm config set`);
    assert.doesNotMatch(text, />>\s*["']?~\/\.npmrc|>\s*["']?~\/\.npmrc/u, `${label} must never write ~/.npmrc`);
  }

  assert.match(setupMjs, /Claude Code/u);
  assert.match(setupMjs, /Codex/u);
  assert.match(setupMjs, /Grok/u);
  assert.match(setupMjs, /Antigravity/u);
  assert.match(setupMjs, /OpenCode/u);
  assert.match(setupMjs, /private Node\.js runtime/u);
});

test("P850 Issue 5: Linux service status reports accurate installed/config/systemd state and desktop helpers check v2 config/host.json first", () => {
  const statusScript = readRepoFile("tool_scripts/status_oysterun_launch_agents.sh");
  assert.match(statusScript, /config=\$\{CONFIG_PATH\}/u);
  assert.match(statusScript, /systemd_unit=/u);
  assert.match(statusScript, /boot_autostart=/u);

  for (const rel of [
    "desktop/linux/oysterun-host-launcher.sh",
    "desktop/linux/oysterun-host-tray.py",
    "desktop/macos/OysterunHostApp/main.swift",
  ]) {
    const src = readRepoFile(rel);
    const v2Idx = src.indexOf("host.json");
    const legacyIdx = src.indexOf("config.json");
    assert.ok(v2Idx !== -1, `${rel} must support v2 config/host.json`);
    if (legacyIdx !== -1) {
      assert.ok(v2Idx < legacyIdx, `${rel} must check config/host.json before legacy config.json`);
    }
  }
});

test("P850 Issue 6: installer has clear progress, idempotent matching-version reuse, safe sudo fallback, and setup has zero outdated jargon", () => {
  const installSh = readRepoFile("static/site_source/downloads/install.sh");
  assert.match(installSh, /Preparing Oysterun-managed Node\.js 22 runtime/u);
  assert.match(installSh, /is already installed and verified\./u);
  assert.match(installSh, /--prefer-offline/u);
  assert.match(installSh, /Skipped %s; Oysterun launcher remains available at/u);

  const setupMjs = readRepoFile("host-service/setup.mjs");
  for (const forbidden of [
    "pid-file Host service",
    "Bootstrap Connector",
    "Linux review installs",
    "This link will point to the App Store when the app is published",
  ]) {
    assert.ok(!setupMjs.includes(forbidden), `setup.mjs still contains outdated jargon: ${forbidden}`);
  }
  assert.match(setupMjs, /https:\/\/oysterun\.com\/download/u);
});

test("P850 Issue 7 (§5.1–§5.3): Skills and EN/ZH website docs align with Local-first, mandatory verified binding, zero grace period, and Design B Bug Report", () => {
  const websiteSkill = readRepoFile("skills/oysterun-website/SKILL.md");
  const bugSkill = readRepoFile("skills/oysterun-bug-report/SKILL.md");
  const chatSkill = readRepoFile("skills/oysterun-session-chat/SKILL.md");
  const indexSkill = readRepoFile("skills/Oysterun/SKILL.md");

  assert.match(websiteSkill, /local_preview_only/u);
  assert.match(websiteSkill, /owner_only/u);
  assert.match(bugSkill, /GET \/bug-reports\/context/u);
  assert.match(bugSkill, /403/u);
  assert.match(chatSkill, /open_path/u);
  assert.match(indexSkill, /Local only/u);

  const docsToCheck = [
    "static/site_source/content/pages/getting-started/start/en.md",
    "static/site_source/content/pages/getting-started/start/zh.md",
    "static/site_source/content/pages/getting-started/install/en.md",
    "static/site_source/content/pages/getting-started/install/zh.md",
    "static/site_source/pages/account-deletion/en.html",
    "static/site_source/pages/account-deletion/zh.html",
    "static/site_source/pages/privacy/en.html",
    "static/site_source/pages/privacy/zh.html",
    "static/site_source/pages/faq/en.html",
    "static/site_source/pages/faq/zh.html",
    "static/site_source/pages/overview/en.html",
    "static/site_source/pages/overview/zh.html",
    "static/site_source/content/pages/guides/connect-phone-again/en.md",
    "static/site_source/content/pages/guides/connect-phone-again/zh.md",
    "static/site_source/content/pages/guides/check-connection/en.md",
    "static/site_source/content/pages/guides/check-connection/zh.md",
    "static/site_source/content/pages/guides/report-a-bug/en.md",
    "static/site_source/content/pages/guides/report-a-bug/zh.md",
  ];
  for (const rel of docsToCheck) {
    const content = readRepoFile(rel);
    assert.doesNotMatch(
      content,
      /14-day|30-day grace|14 天寬限|30 天寬限|countdown banner/iu,
      `${rel} must never advertise a grace period or countdown`
    );
  }

  for (const locale of ["en", "zh"]) {
    const startMd = readRepoFile(`static/site_source/content/pages/getting-started/start/${locale}.md`);
    assert.match(startMd, /Local only/u);
    assert.match(startMd, /Enable Remote Access/u);
    assert.match(startMd, /Help improve Oysterun\?/u);
    assert.match(startMd, /ssh -L 8802:localhost:8802/u);
    assert.match(startMd, /--setup-input-file/u);

    const deletionHtml = readRepoFile(`static/site_source/pages/account-deletion/${locale}.html`);
    assert.match(deletionHtml, /Local only/u);
    assert.match(
      deletionHtml,
      locale === "en"
        ? /If you link a different account later, previously public or password-protected websites stay private until you share them again\./u
        : /日後若改綁其他帳號，原本公開或受密碼保護的網站只限擁有者查看，須重新分享才會對外開放。/u
    );
    assert.match(deletionHtml, /30/u);

    const bugMd = readRepoFile(`static/site_source/content/pages/guides/report-a-bug/${locale}.md`);
    assert.match(bugMd, /Include account email for follow-up/u);
    assert.match(bugMd, /Use a different email/u);
  }
});
