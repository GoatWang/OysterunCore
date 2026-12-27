#!/usr/bin/env node
// P801: Public-repo boundary guard for GoatWang/OysterunCore.
// Fails closed if any tracked file path or text content matches forbidden
// private-only directories, scripts, secrets, or blocked SHA-256 identifiers.
// Scans itself too — contains zero plaintext production IPs, Team IDs, bundle IDs,
// private hostnames, or maintainer usernames.
//
// Usage: node tool_scripts/check_oysteruncore_boundary.mjs [--json] [--root <dir>]

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BOUNDARY_DIGEST_DOMAIN = "oysteruncore-boundary:v1";

export function boundaryDigest(kind, value) {
  return createHash("sha256")
    .update(`${BOUNDARY_DIGEST_DOMAIN}:${kind}:${value}`)
    .digest("hex");
}

export const FORBIDDEN_PATH_PREFIXES = Object.freeze([
  "backend/",
  "operation/",
  "docs/",
  "dev_tools/",
  ".secrets/",
  ".secrets.example/",
  ".codex/skills/",
  ".codex/prompts/",
  ".claude/",
  ".agents/",
  ".teamwork/",
  ".oysterun/",
  "prompts/",
  "evidence/",
  "static/site/",
  "dev/client/phone-app/",
  "dev/client/web-chat/dist/",
]);

export const FORBIDDEN_EXACT_PATHS = Object.freeze([
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "CONTRIBUTING.md",
  "tool_scripts/cloud_backend.sh",
  "tool_scripts/tunnel_relay.sh",
  "tool_scripts/deploy_static_site.sh",
  "tool_scripts/managed_connectivity_rollout.mjs",
  "tool_scripts/relay_daily_check.sh",
  "dev/client/web-chat/capacitor.config.json",
  "dev/client/web-chat/ios/App/App/capacitor.config.json",
  "dev/client/web-chat/android/app/src/main/assets/capacitor.config.json",
  "dev/client/web-chat/ios/oysterun.local.xcconfig",
  "dev/client/web-chat/ios/oysterun.sync.xcconfig",
  "dev/client/web-chat/android/oysterun.local.properties",
  "dev/client/web-chat/android/app/google-services.json",
  "dev/client/web-chat/ios/exportOptions.app-store-connect.plist",
  "dev/client/web-chat/README.routec-capacitor-ios.md",
]);

export const FORBIDDEN_BASENAMES = Object.freeze([
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "exportOptions.app-store-connect.plist",
  "oysterun.local.xcconfig",
  "oysterun.sync.xcconfig",
  "oysterun.local.properties",
  "google-services.json",
  "capacitor.config.json",
]);

export const FORBIDDEN_PATH_PATTERNS = Object.freeze([
  { id: "apple_p8_key_file", regex: /(?:^|\/)AuthKey_[A-Za-z0-9_]+\.p8$/ },
  { id: "private_key_file", regex: /\.(?:p8|p12|mobileprovision|keystore|jks)$/i },
  { id: "dotenv_secret_file", regex: /(?:^|\/)\.env(?:\.[^/]+)?$/ },
  { id: "local_override_file", regex: /(?:^|\/)oysterun\.local\.(?!.*example$)/ },
]);

// Domain-separated SHA-256 digests of blocked private identifiers (zero plaintext).
export const BLOCKED_DIGESTS = Object.freeze({
  ip: Object.freeze([
    "7e5f48956e651856dc952f7ec5f387210393d2539e50a0acf1aeb19d644dbaee",
    "7187aad80a5788a03154b292b2d3f8cc2249df2b24c25cc05f58faf9b3d6a45a",
    "99548cc0a914cd03d777c9ae9a0c7a2841d79455c121ba8b270e2bdd3f886cc0",
    "4e4d8d02b00147b6ceefaed40021c2e723b8b506c2d8bcf299595f623b120ce3"
]),
  team_id: Object.freeze([
    "3d5ad6b7a4face73299655c1765cd66f6292857f6ce64e2ea292ac39b5fb19f8"
]),
  bundle_id: Object.freeze([
    "3644eafa53946eba87053d0a8e80ef2780ae8f06f4da53c3bee4447303277cd4"
]),
  hostname_label: Object.freeze([
    "f21a1f00ae11ec2ce525c7c930a8ee0e8b27f3d1dc2ebba6654c8341f5978e7b",
    "39ad64d8936887474e584702c5e2313cb275514f085973e09c5ff901ad4485d5",
    "0c686f47f6c02128cdc7da22f97236011a12a82506bffb241c94e5e316d2363b",
    "06e258915a60b92feaf70113a13295b3328000c066b8655be0c9a45d938c2708",
    "4833c4e0434162c898927b9ad60c30b12abf332bf015b1e7a32bbcd594974d27",
  ]),
  domain: Object.freeze([
    "90972fc5b17c9cb869668a7b4b6cb526413853e03c17aa8db9a2b8ad927ecd5f",
  ]),
  email: Object.freeze([
    "d223b3c763653c9b9650a7c26f11add404005b7cd1f259db20782e650825eb54",
  ]),
  volume: Object.freeze([
    "39b61385f88b3d1153df32abe01125d6af2e88ea98764d17c4be64a6cc8c772f",
  ]),
  username: Object.freeze([
    "a963325cafef376833ec1396efdf12ca582339335df1a1cfd50a379f924fc78c",
  ]),
});

// Generic non-personal placeholder names allowed in /Users/<name> examples and tests.
export const SAFE_HOME_PLACEHOLDERS = new Set([
  "example",
  "alice",
  "bob",
  "you",
  "user",
  "dev",
  "runner",
  "test",
  "testuser",
  "demo",
  "fixture",
  "me",
  "nobody",
  "owner",
  "private",
  "someone",
  "tester",
  "x",
]);

const PEM_MARKER_REGEX = new RegExp(
  "-----" + "BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE " + "KEY-----"
);
export const STRUCTURAL_CONTENT_RULES = Object.freeze([
  { id: "apple_authkey_p8", regex: /\bAuthKey_[A-Za-z0-9_]+\.p8\b/ },
  { id: "pem_private_key", regex: PEM_MARKER_REGEX },
  { id: "github_pat_token", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { id: "aws_access_key", regex: /\bAKIA[A-Z0-9]{16}\b/ },
]);

function isBinaryBuffer(buf) {
  const limit = Math.min(buf.length, 4096);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function mergeDigestSets(extraBlockedDigests = null) {
  const merge = (key) =>
    new Set([
      ...(BLOCKED_DIGESTS[key] || []),
      ...((extraBlockedDigests && extraBlockedDigests[key]) || []),
    ]);
  return {
    ip: merge("ip"),
    team_id: merge("team_id"),
    bundle_id: merge("bundle_id"),
    hostname_label: merge("hostname_label"),
    domain: merge("domain"),
    email: merge("email"),
    volume: merge("volume"),
    username: merge("username"),
  };
}

export function scanTextContent(text, extraBlockedDigests = null) {
  const found = [];
  const sets = mergeDigestSets(extraBlockedDigests);

  for (const rule of STRUCTURAL_CONTENT_RULES) {
    if (rule.regex.test(text)) {
      found.push(rule.id);
    }
  }

  // Structural /Users/<name> guard: reject non-placeholder user directories.
  const badUsers = new Set();
  for (const match of text.matchAll(/\/Users\/([A-Za-z0-9._-]+)/g)) {
    const user = match[1].toLowerCase();
    if (!SAFE_HOME_PLACEHOLDERS.has(user)) {
      badUsers.add(user);
    }
  }
  if (badUsers.size > 0) {
    found.push("non_placeholder_home_path");
  }

  // Digest-based IPv4 check
  const seenIps = new Set();
  for (const match of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    const ip = match[0];
    if (seenIps.has(ip)) continue;
    seenIps.add(ip);
    if (sets.ip.has(boundaryDigest("ip", ip))) {
      found.push("blocked_production_ip_digest");
      break;
    }
  }

  // Digest-based Apple Team ID check (10-char uppercase alphanumeric tokens)
  const seenTeams = new Set();
  for (const match of text.matchAll(/\b[A-Z0-9]{10}\b/g)) {
    const tok = match[0];
    if (seenTeams.has(tok)) continue;
    seenTeams.add(tok);
    if (sets.team_id.has(boundaryDigest("team_id", tok))) {
      found.push("blocked_apple_team_id_digest");
      break;
    }
  }

  // Digest-based bundle ID check (3-segment base prefix or full id)
  const seenBundles = new Set();
  for (const match of text.matchAll(/\bcom\.[a-z0-9-]+\.[a-z0-9-]+(?:\.[a-z0-9-]+)?\b/g)) {
    const full = match[0];
    const base3 = full.split(".").slice(0, 3).join(".");
    for (const candidate of [full, base3]) {
      if (seenBundles.has(candidate)) continue;
      seenBundles.add(candidate);
      if (sets.bundle_id.has(boundaryDigest("bundle_id", candidate))) {
        found.push("blocked_official_bundle_id_digest");
        break;
      }
    }
    if (found.includes("blocked_official_bundle_id_digest")) break;
  }

  // Digest-based custom/permanent production tunnel & sites hostname check (FQDN + bare h-* host labels)
  const seenLabels = new Set();
  for (const match of text.matchAll(/\b([a-z0-9-]+?)(?:--sites)?\.tunnel\.oysterun\.com\b|\b([a-z0-9-]+?)--sites\b|\b(h-[a-z0-9]{10,})\b/gi)) {
    const label = (match[1] || match[2] || match[3] || "").toLowerCase();
    if (!label || seenLabels.has(label)) continue;
    seenLabels.add(label);
    if (sets.hostname_label.has(boundaryDigest("hostname_label", label))) {
      found.push("blocked_private_hostname_digest");
      break;
    }
  }

  // Digest-based private corporate email & domain check
  const seenEmails = new Set();
  const seenDomains = new Set();
  for (const match of text.matchAll(/\b([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g)) {
    const email = match[0].toLowerCase();
    const dom = match[2].toLowerCase();
    if (!seenEmails.has(email)) {
      seenEmails.add(email);
      if (sets.email.has(boundaryDigest("email", email))) {
        found.push("blocked_private_email_digest");
      }
    }
    const parts = dom.split(".");
    const candidates = parts.length >= 2 ? [dom, parts.slice(-2).join(".")] : [dom];
    for (const candidate of candidates) {
      if (seenDomains.has(candidate)) continue;
      seenDomains.add(candidate);
      if (sets.domain.has(boundaryDigest("domain", candidate))) {
        found.push("blocked_private_domain_digest");
      }
    }
  }
  if (!found.includes("blocked_private_domain_digest")) {
    for (const match of text.matchAll(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/gi)) {
      const fullDom = match[1].toLowerCase();
      const parts = fullDom.split(".");
      const candidates = parts.length >= 2 ? [fullDom, parts.slice(-2).join(".")] : [fullDom];
      let matched = false;
      for (const dom of candidates) {
        if (seenDomains.has(dom)) continue;
        seenDomains.add(dom);
        if (sets.domain.has(boundaryDigest("domain", dom))) {
          found.push("blocked_private_domain_digest");
          matched = true;
          break;
        }
      }
      if (matched) break;
    }
  }

  // Digest-based private external volume check (/Volumes/<name>)
  const seenVolumes = new Set();
  for (const match of text.matchAll(/\/Volumes\/([A-Za-z0-9._-]+)/g)) {
    const vol = match[1].toLowerCase();
    if (seenVolumes.has(vol)) continue;
    seenVolumes.add(vol);
    if (sets.volume.has(boundaryDigest("volume", vol))) {
      found.push("blocked_private_volume_digest");
      break;
    }
  }

  // Digest-based bare username check across word tokens
  const seenWords = new Set();
  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{3,39}/g)) {
    const w = match[0].toLowerCase();
    if (seenWords.has(w)) continue;
    seenWords.add(w);
    if (sets.username.has(boundaryDigest("username", w))) {
      found.push("blocked_maintainer_username_digest");
      break;
    }
  }

  return [...new Set(found)];
}

export function checkTrackedPathsAndContent({ repoRoot, paths, extraBlockedDigests = null }) {
  const violations = [];
  for (const relPath of paths) {
    const normalized = relPath.replaceAll("\\", "/");
    const base = basename(normalized);

    for (const prefix of FORBIDDEN_PATH_PREFIXES) {
      if (normalized.startsWith(prefix)) {
        violations.push({ path: normalized, kind: "forbidden_path_prefix", rule: prefix });
      }
    }
    if (FORBIDDEN_EXACT_PATHS.includes(normalized)) {
      violations.push({ path: normalized, kind: "forbidden_exact_path", rule: normalized });
    }
    if (FORBIDDEN_BASENAMES.includes(base)) {
      violations.push({ path: normalized, kind: "forbidden_basename", rule: base });
    }
    for (const pattern of FORBIDDEN_PATH_PATTERNS) {
      if (pattern.regex.test(normalized)) {
        violations.push({ path: normalized, kind: "forbidden_path_pattern", rule: pattern.id });
      }
    }

    const absPath = join(repoRoot, normalized);
    if (!existsSync(absPath)) continue;
    const st = statSync(absPath);
    if (!st.isFile() || st.size > 10 * 1024 * 1024) continue;
    const buf = readFileSync(absPath);
    if (isBinaryBuffer(buf)) continue;
    const text = buf.toString("utf8");
    for (const ruleId of scanTextContent(text, extraBlockedDigests)) {
      violations.push({ path: normalized, kind: "forbidden_content", rule: ruleId });
    }
  }
  return {
    ok: violations.length === 0,
    repo_root: repoRoot,
    scanned_files: paths.length,
    violations,
  };
}

export function checkOysterunCoreBoundary(repoRoot) {
  const resolvedRoot = resolve(repoRoot);
  const paths = execFileSync("git", ["-C", resolvedRoot, "ls-files", "-z"], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter(Boolean);
  return checkTrackedPathsAndContent({ repoRoot: resolvedRoot, paths });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf("--root");
  const repoRoot =
    rootIndex >= 0 && args[rootIndex + 1]
      ? resolve(args[rootIndex + 1])
      : resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkOysterunCoreBoundary(repoRoot);
  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else if (result.ok) {
    process.stdout.write(
      `check_oysteruncore_boundary: ok (${result.scanned_files} tracked files, 0 violations)\n`
    );
  } else {
    for (const v of result.violations) {
      process.stderr.write(
        `check_oysteruncore_boundary: VIOLATION [${v.kind}:${v.rule}] ${v.path}\n`
      );
    }
  }
  process.exitCode = result.ok ? 0 : 1;
}
