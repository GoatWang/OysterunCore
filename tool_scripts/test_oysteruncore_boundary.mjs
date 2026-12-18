#!/usr/bin/env node
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  boundaryDigest,
  checkOysterunCoreBoundary,
  checkTrackedPathsAndContent,
} from "./check_oysteruncore_boundary.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("OysterunCore repository (including guard scripts themselves) passes boundary guard with zero violations", () => {
  const result = checkOysterunCoreBoundary(repoRoot);
  assert.equal(result.ok, true, JSON.stringify(result.violations, null, 2));
  assert.ok(result.scanned_files > 100, "must scan real tracked repository files");
});

test("boundary guard fails closed on forbidden paths", () => {
  const root = mkdtempSync(join(tmpdir(), "oysteruncore-boundary-paths-"));
  try {
    const forbiddenCases = [
      "backend/app/main.py",
      "operation/connectivity/frps.toml",
      "docs/routec/host_setup.md",
      "dev_tools/benchmark.py",
      ".secrets/prod.env",
      ".secrets.example/cloud.env",
      ".codex/skills/Oysterun/SKILL.md",
      "static/site/index.html",
      "AGENTS.md",
      "static/site_source/content/AGENTS.md",
      "CONTRIBUTING.md",
      "tool_scripts/cloud_backend.sh",
      "tool_scripts/tunnel_relay.sh",
      "tool_scripts/deploy_static_site.sh",
      "tool_scripts/managed_connectivity_rollout.mjs",
      "tool_scripts/relay_daily_check.sh",
      "dev/client/phone-app/Oysterun.xcodeproj/project.pbxproj",
      "dev/client/web-chat/ios/exportOptions.app-store-connect.plist",
      "dev/client/web-chat/ios/oysterun.local.xcconfig",
      "dev/client/web-chat/ios/oysterun.sync.xcconfig",
      "dev/client/web-chat/android/oysterun.local.properties",
      "dev/client/web-chat/capacitor.config.json",
    ];
    for (const rel of forbiddenCases) {
      const target = join(root, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, "placeholder\n");
      const res = checkTrackedPathsAndContent({ repoRoot: root, paths: [rel] });
      assert.equal(res.ok, false, `expected guard to reject forbidden path: ${rel}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("boundary guard fails closed on digest-blocked and structural content markers (synthetic fixtures only)", () => {
  const root = mkdtempSync(join(tmpdir(), "oysteruncore-boundary-content-"));
  try {
    const extraBlockedDigests = {
      ip: [boundaryDigest("ip", "203.0.113.42")],
      team_id: [boundaryDigest("team_id", "SYNTH99999")],
      bundle_id: [boundaryDigest("bundle_id", "com.example.synthapp")],
      hostname_label: [
        boundaryDigest("hostname_label", "synth-prod"),
        boundaryDigest("hostname_label", "h-synthperm123456"),
      ],
      domain: [boundaryDigest("domain", "synthcorp.invalid")],
      email: [boundaryDigest("email", "person@synthcorp.invalid")],
      volume: [boundaryDigest("volume", "synth-archive-vol")],
      username: [boundaryDigest("username", "synthperson99")],
    };

    const markerCases = [
      ["synthetic_blocked_ip", "server=203.0.113.42:443", "blocked_production_ip_digest"],
      ["synthetic_blocked_team", "DEVELOPMENT_TEAM = SYNTH99999;", "blocked_apple_team_id_digest"],
      ["synthetic_blocked_bundle_exact", "bundle=com.example.synthapp", "blocked_official_bundle_id_digest"],
      ["synthetic_blocked_bundle_sub", "bundle=com.example.synthapp.beta", "blocked_official_bundle_id_digest"],
      ["synthetic_blocked_tunnel_host", "https://synth-prod.tunnel.oysterun.com", "blocked_private_hostname_digest"],
      ["synthetic_blocked_sites_host", "https://synth-prod--sites.tunnel.oysterun.com", "blocked_private_hostname_digest"],
      ["synthetic_blocked_perm_host_fqdn", "https://h-synthperm123456.tunnel.oysterun.com", "blocked_private_hostname_digest"],
      ["synthetic_blocked_perm_host_bare", "host_id=h-synthperm123456", "blocked_private_hostname_digest"],
      ["synthetic_blocked_email", "bound_email_display: person@synthcorp.invalid", "blocked_private_email_digest"],
      ["synthetic_blocked_domain_email", "other@synthcorp.invalid", "blocked_private_domain_digest"],
      ["synthetic_blocked_domain_url", "https://portal.synthcorp.invalid/login", "blocked_private_domain_digest"],
      ["synthetic_blocked_bare_user", "synthperson99@host agents %", "blocked_maintainer_username_digest"],
      ["non_placeholder_home", "path=/Users/" + "randomperson/Projects/App", "non_placeholder_home_path"],
      ["synthetic_blocked_volume", "mount=/Volumes/Synth-Archive-Vol/archive", "blocked_private_volume_digest"],
      ["authkey_p8", "key=" + "AuthKey" + "_SYNTH123.p8", "apple_authkey_p8"],
      ["pem_key", "-----" + "BEGIN PRIVATE " + "KEY-----", "pem_private_key"],
    ];

    for (const [label, payload, expectedRule] of markerCases) {
      const rel = `host-service/${label}.txt`;
      const target = join(root, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `sample: ${payload}\n`);
      const res = checkTrackedPathsAndContent({
        repoRoot: root,
        paths: [rel],
        extraBlockedDigests,
      });
      assert.equal(res.ok, false, `expected guard to reject ${label}`);
      assert.ok(
        res.violations.some((v) => v.rule === expectedRule),
        `expected rule ${expectedRule} for ${label}, got ${JSON.stringify(res.violations)}`
      );
    }

    // Confirm clean example content passes
    const cleanRel = "host-service/clean.txt";
    writeFileSync(
      join(root, cleanRel),
      "bundle=com.example.oysteruncore team=TEAMID1234 ip=198.51.100.10 home=/Users/example host=demo-host.tunnel.oysterun.com\n"
    );
    const cleanRes = checkTrackedPathsAndContent({
      repoRoot: root,
      paths: [cleanRel],
      extraBlockedDigests,
    });
    assert.equal(cleanRes.ok, true, JSON.stringify(cleanRes.violations));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
