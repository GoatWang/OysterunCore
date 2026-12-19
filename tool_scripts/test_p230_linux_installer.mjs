#!/usr/bin/env node
// P452: the production-isolation guard runs before any Host module is imported.
import "../host-service/production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(root, "static/site_source/downloads/install.sh");
const generatedPath = path.join(root, "static/site/install.sh");
const source = await fs.readFile(sourcePath, "utf8");
const generated = await fs.readFile(generatedPath, "utf8");
const manifest = JSON.parse(
  await fs.readFile(
    path.join(root, "static/site_source/manifests/host_install.json"),
    "utf8"
  )
);

assert.equal(generated, source, "authored and generated installer must match");
assert.equal(
  manifest.universal_installer_command,
  "curl -fsSL https://oysterun.com/install.sh | bash"
);
assert.doesNotMatch(manifest.universal_installer_command, /sudo bash/u);

assert.match(source, /--no-modify-path/u);
assert.match(source, /--config-dir/u);
assert.match(source, /Oysterun-managed Node\.js 22/u);
assert.match(source, /latest-v22\.x\/SHASUMS256\.txt/u);
assert.match(source, /official Node\.js 22 artifact checksum mismatch/u);
assert.match(source, /\.local\/share\/oysterun\/runtime/u);
assert.match(source, /managed_runtime_path=.*node_release_dir\/bin/u);
assert.match(source, /run_user mkdir -p "\$runtime_root"/u);
assert.match(source, /install -o "\$target_uid" -g "\$target_gid" -m 755/u);
assert.match(source, /verified package staging/u);
assert.match(source, /oysterun@\$selected_version/u);
assert.match(source, /node-datachannel/u);
assert.match(source, /better-sqlite3/u);
assert.match(source, /--channel latest\|beta/u);
assert.match(source, /onboard --channel/u);
assert.match(source, /--update-required/u);
assert.match(source, /--repair-required/u);
const versionCompareMatch = source.match(/version_compare_script='([^']+)'/u);
assert.ok(versionCompareMatch, "installer must expose its inline version comparison program");
const versionCompareScript = versionCompareMatch[1];
for (const [selected, installed, expected] of [
  ["1.5.8", "1.5.8", "0"],
  ["1.6.0-beta.13", "1.5.8", "1"],
  ["1.5.8", "1.6.0-beta.13", "-1"],
  ["1.6.0-beta.13", "1.6.0-beta.12", "1"],
]) {
  const comparison = spawnSync(
    process.execPath,
    ["-e", versionCompareScript, selected, installed],
    { encoding: "utf8" }
  );
  assert.equal(
    comparison.status,
    0,
    `version comparison must parse for ${selected} and ${installed}: ${comparison.stderr}`
  );
  assert.equal(comparison.stdout.trim(), expected);
}
assert.match(source, /another Oysterun install, update, or repair is already running/u);
assert.match(source, /Managed by Oysterun installer/u);
assert.match(source, /Oysterun managed PATH/u);
assert.ok(
  source.includes('fs.writeFileSync(p,`\${s}\\n\\n\${b}\\nexport PATH=')
);
assert.ok(
  !source.includes('fs.writeFileSync(p,`\${s}\\\\n\\\\n\${b}')
);
assert.match(source, /Current terminal command: oysterun/u);
assert.match(source, /Missing onboarding inputs:/u);
assert.match(source, /Resume the same command from a terminal or with --setup-input-file/u);
assert.match(source, /OYSTERUN_INSTALL_TEST_PACKAGE/u);
assert.match(source, /isolated test package must be contained by TEST_ROOT/u);
// The managed prefix applies only to Oysterun’s npm invocation.
assert.doesNotMatch(source, /\bconfig\s+set\s+prefix\b/u);
assert.match(source, /NPM_CONFIG_PREFIX="\$npm_prefix" "\$node_bin" "\$npm_cli" install -g/u);
assert.doesNotMatch(source, /userdel/u);
assert.doesNotMatch(source, /NodeSource|setup_22\.x/u);
assert.doesNotMatch(source, /install node@22|brew install/u);
assert.doesNotMatch(source, /Guided setup was skipped/u);
assert.doesNotMatch(source, /use 'oysterun service:update/u);
assert.doesNotMatch(source, /Restart Oysterun Host now\?/u);

for (const locale of ["en", "zh"]) {
  const home = await fs.readFile(path.join(root, `static/site/${locale}/index.html`), "utf8");
  assert.match(home, /https:\/\/oysterun\.com\/install\.sh/u);
  const guide = await fs.readFile(
    path.join(root, `static/site/getting-started/${locale}/index.html`),
    "utf8"
  );
  assert.match(guide, /Node\.js 22/u);
  assert.doesNotMatch(guide, /npm install -g oysterun@latest/u);
}

const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oysterun-p262-installer-"));
const fakeBin = path.join(fixtureRoot, "bin");
const fakeHomeCreated = path.join(fixtureRoot, "home");
await fs.mkdir(fakeBin);
await fs.mkdir(fakeHomeCreated);
const fakeHome = await fs.realpath(fakeHomeCreated);
const localUid = String(process.getuid());
const localGid = String(process.getgid());

async function executable(name, body) {
  const target = path.join(fakeBin, name);
  await fs.writeFile(target, body, { mode: 0o755 });
  return target;
}

await executable(
  "uname",
  `#!/bin/sh
if [ "\${1:-}" = -m ]; then printf '%s\n' "\${P230_FAKE_ARCH:-x86_64}"; else printf '%s\n' "\${P230_FAKE_OS:-Linux}"; fi
`
);
await executable(
  "id",
  `#!/bin/sh
case "\${1:-}" in
  -u) [ "\$#" -gt 1 ] && printf '%s\n' "${localUid}" || printf '%s\n' "\${P230_FAKE_UID:-${localUid}}" ;;
  -g) printf '%s\n' "${localGid}" ;;
  -un) printf '%s\n' 'alice' ;;
  oysterun) exit 1 ;;
  *) /usr/bin/id "\$@" ;;
esac
`
);
await executable(
  "getent",
  `#!/bin/sh
printf 'alice:x:%s:%s::%s:/bin/bash\n' "${localUid}" "${localGid}" "${fakeHome}"
`
);
await executable(
  "stat",
  `#!/bin/sh
case "\${1:-}" in -c|-f) printf '%s\n' "${localUid}";; *) /usr/bin/stat "\$@";; esac
`
);
await executable(
  "dscl",
  `#!/bin/sh
printf 'NFSHomeDirectory: %s\n' "${fakeHome}"
`
);

function dryRun({ osName = "Linux", arch = "x86_64", osRelease, extraArgs = [], extraEnv = {} } = {}) {
  return spawnSync("/bin/bash", [sourcePath, "--dry-run", ...extraArgs], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      HOME: fakeHome,
      P230_FAKE_OS: osName,
      P230_FAKE_ARCH: arch,
      P230_FAKE_UID: localUid,
      P230_TEST_OS_RELEASE: osRelease,
      OYSTERUN_CONFIG_DIR: "",
      ...extraEnv,
    },
  });
}

try {
  assert.equal(
    spawnSync(path.join(fakeBin, "id"), ["-un"], { encoding: "utf8" }).stdout.trim(),
    "alice"
  );
  assert.match(
    spawnSync(path.join(fakeBin, "getent"), ["passwd", "alice"], {
      encoding: "utf8",
    }).stdout,
    new RegExp(fakeHome.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u")
  );
  const ubuntuRelease = path.join(fixtureRoot, "ubuntu-release");
  await fs.writeFile(ubuntuRelease, "ID=ubuntu\nVERSION_ID=24.04\n");
  for (const arch of ["x86_64", "arm64"]) {
    const result = dryRun({ osRelease: ubuntuRelease, arch });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Oysterun-managed Node\.js 22 verified/u);
    assert.match(result.stdout, /resolve one exact oysterun@beta/u);
    assert.match(result.stdout, /stage and verify oysterun@/u);
    assert.match(result.stdout, /onboard --channel beta/u);
  }

  const explicitLatest = dryRun({
    osRelease: ubuntuRelease,
    extraArgs: ["--channel", "latest"],
  });
  assert.equal(explicitLatest.status, 0, explicitLatest.stderr);
  assert.match(explicitLatest.stdout, /resolve one exact oysterun@latest/u);
  assert.match(explicitLatest.stdout, /onboard --channel latest/u);

  const explicitBeta = dryRun({
    osRelease: ubuntuRelease,
    extraArgs: ["--channel", "beta"],
  });
  assert.equal(explicitBeta.status, 0, explicitBeta.stderr);
  assert.match(explicitBeta.stdout, /resolve one exact oysterun@beta/u);
  assert.match(explicitBeta.stdout, /onboard --channel beta/u);

  const debianRelease = path.join(fixtureRoot, "debian-release");
  await fs.writeFile(debianRelease, "ID=debian\nVERSION_ID=12\n");
  const debian = dryRun({ osRelease: debianRelease });
  assert.notEqual(debian.status, 0);
  assert.match(debian.stderr, /supported Linux distribution: Ubuntu 22\.04 or newer/u);
  assert.doesNotMatch(debian.stdout, /stage and verify oysterun/u);

  const oldUbuntuRelease = path.join(fixtureRoot, "old-ubuntu-release");
  await fs.writeFile(oldUbuntuRelease, "ID=ubuntu\nVERSION_ID=20.04\n");
  const oldUbuntu = dryRun({ osRelease: oldUbuntuRelease });
  assert.notEqual(oldUbuntu.status, 0);
  assert.match(oldUbuntu.stderr, /Ubuntu 22\.04 or newer is required/u);

  for (const arch of ["x86_64", "arm64"]) {
    const mac = dryRun({ osName: "Darwin", arch });
    assert.equal(mac.status, 0, mac.stderr);
    assert.match(mac.stdout, new RegExp(`darwin-${arch === "arm64" ? "arm64" : "x64"}\\.tar\\.gz`, "u"));
    assert.doesNotMatch(mac.stdout, /Homebrew|brew install/u);
  }

  const customConfig = path.join(fakeHome, "custom-oysterun-config");
  const custom = dryRun({
    osRelease: ubuntuRelease,
    extraArgs: ["--config-dir", customConfig, "--no-modify-path"],
  });
  assert.equal(custom.status, 0, custom.stderr);
  assert.match(custom.stdout, /Shell profile unchanged \(--no-modify-path\)/u);
  assert.doesNotMatch(custom.stdout, /custom OYSTERUN_CONFIG_DIR is ambiguous/u);

  // S1 B2: Desktop Linux dry-run wires automatic Linux desktop entry install; headless SSH & macOS skip it.
  const desktopLinux = dryRun({
    osRelease: ubuntuRelease,
    extraEnv: {
      DISPLAY: ":0",
      WAYLAND_DISPLAY: "",
      XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
      SSH_CONNECTION: "",
      SSH_CLIENT: "",
      SSH_TTY: "",
    },
  });
  assert.equal(desktopLinux.status, 0, desktopLinux.stderr);
  assert.match(
    desktopLinux.stdout,
    /\+ install Linux desktop entry for alice via .*tool_scripts\/install_linux_desktop_entry\.sh/u
  );

  const headlessSshLinux = dryRun({
    osRelease: ubuntuRelease,
    extraEnv: {
      DISPLAY: "",
      WAYLAND_DISPLAY: "",
      XDG_CURRENT_DESKTOP: "",
      SSH_CONNECTION: "10.0.0.1 51234 10.0.0.2 22",
      SSH_CLIENT: "10.0.0.1 51234 22",
      SSH_TTY: "/dev/pts/0",
    },
  });
  assert.equal(headlessSshLinux.status, 0, headlessSshLinux.stderr);
  assert.doesNotMatch(headlessSshLinux.stdout, /install Linux desktop entry/u);

  const macDesktopEnv = dryRun({
    osName: "Darwin",
    arch: "arm64",
    extraEnv: {
      DISPLAY: ":0",
      SSH_CONNECTION: "",
      SSH_CLIENT: "",
      SSH_TTY: "",
    },
  });
  assert.equal(macDesktopEnv.status, 0, macDesktopEnv.stderr);
  assert.doesNotMatch(macDesktopEnv.stdout, /install Linux desktop entry/u);
} finally {
  await fs.rm(fixtureRoot, { recursive: true, force: true });
}

console.log("P262 universal installer contract and dry-run platform dispatch: PASS");
