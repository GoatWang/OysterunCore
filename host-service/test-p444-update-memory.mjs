// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { continuityDigest } from "./lifecycle-continuity.mjs";
import {
  CONTINUITY_PACKAGE_DIGEST_CHUNK_BYTES,
  digestContinuityPackage,
} from "./lifecycle-continuity-assets.mjs";
import {
  OYSTERUN_SETUP_MIN_COMBINED_MEMORY_BYTES,
  OYSTERUN_UPDATE_MEMORY_HELP_URL,
  OYSTERUN_UPDATE_MIN_AVAILABLE_MEMORY_BYTES,
  assertSufficientLinuxUpdateMemory,
  buildLinuxSetupMemoryWarning,
  parseLinuxMemoryInfo,
} from "./update-memory-preflight.mjs";
import { scanPublicDocumentation } from "../tool_scripts/check_public_documentation.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

function legacyDigestContinuityPackage(root) {
  const hash = createHash("sha256");
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      const kind = stat.isSymbolicLink()
        ? "link"
        : stat.isDirectory()
          ? "directory"
          : stat.isFile()
            ? "file"
            : null;
      assert.ok(kind);
      hash.update(JSON.stringify([relative(root, path), kind, stat.mode & 0o777]));
      if (kind === "file") hash.update(continuityDigest(readFileSync(path)));
      if (kind === "link") hash.update(JSON.stringify(readlinkSync(path)));
      if (kind === "directory") visit(path);
    }
  };
  visit(root);
  return hash.digest("hex");
}

function memoryInfo({
  totalMiB,
  availableMiB,
  swapTotalMiB,
  swapFreeMiB,
}) {
  return parseLinuxMemoryInfo(`MemTotal:       ${totalMiB * 1024} kB
MemAvailable:   ${availableMiB * 1024} kB
SwapTotal:      ${swapTotalMiB * 1024} kB
SwapFree:       ${swapFreeMiB * 1024} kB
`);
}

test("P444 streams regular files in 1 MiB chunks without changing the package digest", () => {
  assert.equal(CONTINUITY_PACKAGE_DIGEST_CHUNK_BYTES, MIB);
  const fixture = mkdtempSync(join(tmpdir(), "oysterun-p444-digest-"));
  try {
    mkdirSync(join(fixture, "nested"));
    writeFileSync(join(fixture, "nested", "large.bin"), Buffer.alloc(3 * MIB + 177, 0xa5));
    writeFileSync(join(fixture, "launcher"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(fixture, "launcher"), 0o755);
    assert.equal(digestContinuityPackage(fixture), legacyDigestContinuityPackage(fixture));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
test("P444 rejects a 1 GB Linux Host without swap using the Owner-approved copy", () => {
  assert.equal(OYSTERUN_UPDATE_MIN_AVAILABLE_MEMORY_BYTES, GIB);
  const observed = memoryInfo({
    totalMiB: 961,
    availableMiB: 630,
    swapTotalMiB: 0,
    swapFreeMiB: 0,
  });
  assert.throws(
    () => assertSufficientLinuxUpdateMemory({ readMemoryInfo: () => observed }),
    (error) => {
      assert.equal(error.code, "OYSTERUN_UPDATE_INSUFFICIENT_MEMORY");
      assert.equal(error.helpUrl, OYSTERUN_UPDATE_MEMORY_HELP_URL);
      assert.equal(
        error.message,
        "This machine does not have enough free memory to update Oysterun safely. Available: 630 MiB memory + 0 MiB swap. Needed: about 1 GiB. Add at least 2 GiB of swap, or use a machine with 2 GB or more memory, then try again."
      );
      return true;
    }
  );
});

test("P444 allows the supported 1 GB plus 2 GiB swap and 2 GB profiles", () => {
  const oneGbWithSwap = memoryInfo({
    totalMiB: 961,
    availableMiB: 520,
    swapTotalMiB: 2048,
    swapFreeMiB: 2048,
  });
  const twoGb = memoryInfo({
    totalMiB: 1970,
    availableMiB: 1535,
    swapTotalMiB: 0,
    swapFreeMiB: 0,
  });
  assert.equal(
    assertSufficientLinuxUpdateMemory({ readMemoryInfo: () => oneGbWithSwap }).status,
    "passed"
  );
  assert.equal(
    assertSufficientLinuxUpdateMemory({ readMemoryInfo: () => twoGb }).status,
    "passed"
  );
});

test("P444 Setup warning is nonblocking and uses physical memory plus swap", () => {
  assert.equal(OYSTERUN_SETUP_MIN_COMBINED_MEMORY_BYTES, 2 * GIB);
  const unsupported = memoryInfo({
    totalMiB: 961,
    availableMiB: 630,
    swapTotalMiB: 0,
    swapFreeMiB: 0,
  });
  assert.equal(
    buildLinuxSetupMemoryWarning({ readMemoryInfo: () => unsupported }),
    "This machine has 0.9 GiB of memory plus swap. Oysterun updates need 2 GB of memory, or 1 GB plus 2 GiB of swap. Updates will be refused until you add swap."
  );
  assert.equal(
    buildLinuxSetupMemoryWarning({
      readMemoryInfo: () => memoryInfo({
        totalMiB: 961,
        availableMiB: 630,
        swapTotalMiB: 2048,
        swapFreeMiB: 2048,
      }),
    }),
    null
  );
});

test("P444 applies the memory gate before update state, continuity, and staging mutation", () => {
  const server = readFileSync(join(REPO_ROOT, "host-service", "server.mjs"), "utf8");
  const schedule = server.slice(server.indexOf("async function scheduleOysterunPackageUpdate"));
  assert.ok(schedule.indexOf("assertSufficientLinuxUpdateMemory()") < schedule.indexOf("const attemptId"));
  assert.ok(schedule.indexOf("assertSufficientLinuxUpdateMemory()") < schedule.indexOf("prepareHostContinuity({"));

  const installer = readFileSync(
    join(REPO_ROOT, "tool_scripts", "install_oysterun_update.mjs"),
    "utf8"
  );
  const install = installer.slice(installer.indexOf("export async function installOysterunUpdate"));
  assert.ok(install.indexOf("assertSufficientLinuxUpdateMemory()") < install.indexOf("mkdtempSync("));
});

test("P444 presents the exact English warning and swap link in Setup, UI, CLI, and docs", () => {
  const setup = readFileSync(join(REPO_ROOT, "host-service", "setup.mjs"), "utf8");
  const cli = readFileSync(
    join(REPO_ROOT, "host-service", "cli", "run-host-lifecycle.mjs"),
    "utf8"
  );
  const preferences = readFileSync(
    join(
      REPO_ROOT,
      "dev/client/web-chat/src/oysterun/surfaces/settings/HostPreferencesSurface.tsx"
    ),
    "utf8"
  );
  const publicGuide = readFileSync(join(REPO_ROOT, "docs", "routec", "host_setup.md"), "utf8");
  const websiteGuide = readFileSync(
    join(REPO_ROOT, "static", "site_source", "content", "pages", "getting-started", "install", "en.md"),
    "utf8"
  );
  const quickStart = readFileSync(
    join(REPO_ROOT, "static", "site_source", "content", "pages", "getting-started", "start", "en.md"),
    "utf8"
  );

  assert.match(setup, /buildLinuxSetupMemoryWarning\(\)/u);
  assert.match(cli, /Add Linux swap:/u);
  assert.match(
    preferences,
    /<a href=\{UPDATE_MEMORY_HELP_URL\} target="_blank" rel="noreferrer">Add Linux swap<\/a>/u
  );
  assert.match(preferences, /This machine does not have enough free memory to update Oysterun safely\./u);
  assert.match(publicGuide, /System requirements/iu);
  assert.match(publicGuide, /1 GB of memory plus at least 2 GiB of swap/u);
  assert.match(publicGuide, /at least 2 GiB free while updating/u);
  assert.match(publicGuide, /swapon --show/u);

  assert.match(websiteGuide, /## Check the requirements \{#requirements\}/u);
  assert.match(websiteGuide, /1 GB plus about 2 GB of swap \(Linux shows it as 2 GiB\)/u);
  assert.match(websiteGuide, /at least 2 GiB free during an update/u);
  assert.match(websiteGuide, /swapon --show/u);
  assert.match(
    quickStart,
    /\/getting-started\/install\/en\/index\.html#add-linux-swap/u
  );
});

test("P444 Host setup page remains authoring-ready", () => {
  const audit = scanPublicDocumentation({
    pagePath: join(REPO_ROOT, "docs", "routec", "host_setup.md"),
  });
  assert.equal(audit.error_count, 0, JSON.stringify(audit.corpus_issues));
  assert.equal(
    audit.warning_count,
    0,
    JSON.stringify(
      audit.pages
        .filter((page) => page.issues.length)
        .map((page) => ({ path: page.path, issues: page.issues }))
    )
  );
});
