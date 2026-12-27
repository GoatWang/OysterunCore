// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
// P881 comprehensive contract & regression suite (Delivery Contract 1-4; MCU-05..MCU-07):
// 1. Bundled private tmux asset manifest, multi-platform binary portability (macOS arm64/x64
//    minos=13.0 zero-Homebrew + Linux arm64/x64 static musl), terminfo, licenses, verify startup.
// 2. Strict failure classification (missing binary, non-executable, wrong arch, missing lib,
//    integrity mismatch, symlink escape, protocol mismatch vs server_gone), ZERO PATH fallback,
//    and P449 user-facing error translation without path/POSIX leaks.
// 3. Process continuity (identical shell PID, foreground PID, TTY, monotonic counter, in-memory
//    sentinel, zero command replay) across browser disconnect/reconnect, Host restart, package
//    replacement, update with protocol version change, failed rollback, legacy external tmux
//    adoption/coexistence, normal exit negative, 0700/0600 permissions, and zero plaintext leak.
// 4. Scoped uninstall (sibling Host A + Host B + user personal tmux + ~/.tmux.conf + unowned
//    legacy socket + adopted owned legacy socket + busy vs idle preservation + rollback-pinned
//    runtime protection + unused private-tmux GC + fail-loud on control error).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRIVATE_TMUX_ORIGIN,
  buildRollbackHostEnv,
  classifyTmuxError,
  ensureRetainedPrivateTmux,
  isTmuxControlFailure,
  isTmuxServerConfirmedGone,
  preparePreP881RollbackTmuxCompat,
  privateTmuxCacheRoot,
  privateTmuxTargetKey,
  pruneUnusedPrivateTmuxRuntimes,
  readPrivateTmuxManifest,
  resolveBundledPrivateTmux,
  resolveRetainedPrivateTmux,
  sha256File,
  verifyPrivateTmuxExecutable,
} from "./private-tmux-runtime.mjs";
import { TerminalSessionManager, hostSocketKey } from "./terminal-session-manager.mjs";
import { classifyPaneListOutput, removeHostTerminals } from "./host-terminal-cleanup.mjs";
import {
  renderServiceDefinition,
  snapshotServiceDefinition,
  restoreServiceDefinitionSnapshot,
} from "./service-definition-migration.mjs";
import {
  applyRollbackEnvironmentOverridesToBootUnit,
  bootAutostartPaths,
  renderBootUnit,
} from "./linux-boot-autostart.mjs";
import { classifyHostErrorForUser, formatHostActionError } from "./user-error-translation.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function makeShortTemp(t, prefix) {
  // Unix socket paths have a ~104-byte limit on macOS; keep temp roots short under /tmp.
  const dir = mkdtempSync(join("/tmp", prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createFakeDevice() {
  const rec = { output: Buffer.alloc(0), messages: [], closed: null };
  rec.sink = {
    output: (buf) => { rec.output = Buffer.concat([rec.output, buf]); },
    message: (msg) => { rec.messages.push(msg); },
    closed: (reason) => { rec.closed = reason; },
  };
  rec.text = () => rec.output.toString("utf8");
  return rec;
}

async function waitFor(label, predicate, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 30));
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== "ESRCH";
  }
}

function killSocketBestEffort(tmuxBin, socketPath) {
  if (!tmuxBin || !socketPath) return;
  try {
    spawnSync(tmuxBin, ["-f", "/dev/null", "-S", socketPath, "kill-server"], { encoding: "utf8" });
  } catch {
    // ignore
  }
}

function readProcStart(pid) {
  return execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { encoding: "utf8" }).trim();
}

// =============================================================================
// 1. Bundled Asset Manifest, Portability, Licenses & Terminfo (Delivery Contract 1)
// =============================================================================
test("1. Bundled private tmux manifest, 4 platform binaries, portability, terminfo & upstream licenses", () => {
  const { manifest, assetsRoot } = readPrivateTmuxManifest(REPO_ROOT);
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.tmux_version, "3.8a");
  assert.equal(manifest.protocol_version, 8);
  assert.ok(existsSync(join(assetsRoot, "README.md")), "README.md must document upstream/build/patch procedure");

  for (const key of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]) {
    const target = manifest.targets[key];
    assert.ok(target, `missing target ${key}`);
    const binPath = join(assetsRoot, target.relative_path);
    assert.ok(existsSync(binPath), `missing binary for ${key}`);
    const st = statSync(binPath);
    assert.ok((st.mode & 0o111) !== 0, `${key} binary must be executable`);
    assert.equal(st.size, target.bytes);
    assert.equal(sha256File(binPath), target.sha256);

    const fileDesc = execFileSync("file", ["-b", binPath], { encoding: "utf8" }).trim();
    if (key === "darwin-arm64") {
      assert.match(fileDesc, /Mach-O 64-bit executable arm64/);
    } else if (key === "darwin-x64") {
      assert.match(fileDesc, /Mach-O 64-bit executable x86_64/);
    } else if (key === "linux-arm64") {
      assert.match(fileDesc, /ELF 64-bit.*ARM aarch64.*statically linked/);
    } else if (key === "linux-x64") {
      assert.match(fileDesc, /ELF 64-bit.*x86-64.*statically linked/);
    }

    if (process.platform === "darwin" && key.startsWith("darwin-")) {
      const libs = execFileSync("otool", ["-L", binPath], { encoding: "utf8" })
        .split(/\r?\n/)
        .slice(1)
        .map((line) => line.trim().split(/\s+/)[0])
        .filter(Boolean);
      for (const lib of libs) {
        assert.match(
          lib,
          /^\/usr\/lib\/(libSystem\.B\.dylib|libresolv\.9\.dylib)$/,
          `${key} links forbidden non-system library: ${lib}`
        );
      }
      const buildInfo = execFileSync("otool", ["-l", binPath], { encoding: "utf8" });
      assert.match(buildInfo, /minos 13\.0/, `${key} must target macOS 13.0+`);
      const undefSyms = execFileSync("nm", ["-u", binPath], { encoding: "utf8" });
      assert.doesNotMatch(undefSyms, /^_pipe2$/m, `${key} must not depend on macOS 27 _pipe2`);
    }
  }

  for (const [rel, expectedSha] of Object.entries(manifest.licenses)) {
    const abs = join(assetsRoot, rel);
    assert.ok(existsSync(abs), `missing license ${rel}`);
    assert.equal(sha256File(abs), expectedSha);
  }
  assert.ok(manifest.licenses["licenses/COPYING.tmux"]);
  assert.ok(manifest.licenses["licenses/LICENSE.libevent"]);
  assert.ok(manifest.licenses["licenses/COPYING.ncurses"]);
  assert.ok(manifest.licenses["licenses/LICENSE.utf8proc"]);
  assert.ok(manifest.licenses["licenses/COPYRIGHT.musl"]);

  for (const [rel, expectedSha] of Object.entries(manifest.terminfo_entries)) {
    const abs = join(assetsRoot, rel);
    assert.ok(existsSync(abs), `missing terminfo ${rel}`);
    assert.equal(sha256File(abs), expectedSha);
  }
  assert.ok(manifest.terminfo_entries["terminfo/t/tmux-256color"]);
  assert.ok(manifest.terminfo_entries["terminfo/x/xterm-256color"]);

  const verified = verifyPrivateTmuxExecutable({ packageRoot: REPO_ROOT });
  assert.equal(verified.verified, true);
  assert.equal(verified.reportedVersion, "tmux 3.8a");
});

// =============================================================================
// 2. Strict Error Classification, Integrity Gates, ZERO PATH Fallback & P449
// =============================================================================
test("2. Missing binary, non-exec, tampered SHA, symlink escape, wrong arch & missing lib NEVER fall back to PATH", async (t) => {
  const root = makeShortTemp(t, "p881err-");
  const pkgRoot = join(root, "pkg");
  const assetsSrc = join(REPO_ROOT, "host-service", "assets", "private-tmux");
  const assetsDst = join(pkgRoot, "host-service", "assets", "private-tmux");
  cpSync(assetsSrc, assetsDst, { recursive: true });
  const targetKey = privateTmuxTargetKey();
  const binPath = join(assetsDst, "bin", targetKey, "tmux");

  // 2a. Tampered SHA-256 -> integrity_failed
  writeFileSync(binPath, "#!/bin/sh\necho tampered\n");
  chmodSync(binPath, 0o755);
  assert.throws(
    () => resolveBundledPrivateTmux({ packageRoot: pkgRoot }),
    (err) => err.code === "TMUX_PRIVATE_INTEGRITY_FAILED" && classifyTmuxError(err).kind === "integrity_failed"
  );

  // 2b. Non-executable -> permission_denied
  cpSync(join(assetsSrc, "bin", targetKey, "tmux"), binPath, { force: true });
  chmodSync(binPath, 0o644);
  assert.throws(
    () => resolveBundledPrivateTmux({ packageRoot: pkgRoot }),
    (err) => err.code === "TMUX_PRIVATE_BINARY_NOT_EXECUTABLE" && classifyTmuxError(err).kind === "permission_denied"
  );

  // 2c. Symlink escape outside assets root -> integrity_failed (PATH_ESCAPE)
  const outsideBin = join(root, "outside-tmux");
  cpSync(join(assetsSrc, "bin", targetKey, "tmux"), outsideBin);
  chmodSync(outsideBin, 0o755);
  rmSync(binPath);
  symlinkSync(outsideBin, binPath);
  assert.throws(
    () => resolveBundledPrivateTmux({ packageRoot: pkgRoot }),
    (err) => err.code === "TMUX_PRIVATE_PATH_ESCAPE" && classifyTmuxError(err).kind === "integrity_failed"
  );

  // 2d. Missing binary -> missing_binary, and TerminalSessionManager NEVER falls back to PATH
  rmSync(binPath);
  const fakePathDir = join(root, "path-bin");
  mkdirSync(fakePathDir, { recursive: true });
  const marker = join(root, "path-fallback-touched");
  const pathTmux = join(fakePathDir, "tmux");
  writeFileSync(pathTmux, `#!/bin/sh\necho BAD > ${JSON.stringify(marker)}\nexit 0\n`);
  chmodSync(pathTmux, 0o755);

  const prevPath = process.env.PATH;
  const prevOverride = process.env.OYSTERUN_TMUX_COMMAND;
  try {
    process.env.PATH = `${fakePathDir}:/usr/bin:/bin`;
    delete process.env.OYSTERUN_TMUX_COMMAND;
    const mgr = new TerminalSessionManager({
      packageRoot: pkgRoot,
      configDir: join(root, "cfg"),
      homePath: join(root, "home"),
      socketRoot: join(root, "otx"),
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    assert.equal(mgr.tmuxCommand, null);
    await assert.rejects(
      () => mgr.startSession("alice", root),
      (err) => err.code === "TMUX_PRIVATE_BINARY_MISSING" && isTmuxControlFailure(err)
    );
    assert.equal(existsSync(marker), false, "must NEVER fall back to PATH tmux");
  } finally {
    process.env.PATH = prevPath;
    if (prevOverride !== undefined) process.env.OYSTERUN_TMUX_COMMAND = prevOverride;
  }

  // 2e. Unsupported platform/arch
  assert.throws(
    () => resolveBundledPrivateTmux({ packageRoot: REPO_ROOT, platform: "freebsd", arch: "riscv64" }),
    (err) => err.code === "TMUX_PRIVATE_UNSUPPORTED_PLATFORM"
  );

  // 2f. Error classification matrix (wrong_architecture, missing_library, protocol_mismatch, server_gone)
  assert.equal(classifyTmuxError({ code: "ENOEXEC", message: "spawn ENOEXEC" }).kind, "wrong_architecture");
  assert.equal(classifyTmuxError({ stderr: "Bad CPU type in executable" }).kind, "wrong_architecture");
  assert.equal(classifyTmuxError({ stderr: "Exec format error" }).kind, "wrong_architecture");
  assert.equal(classifyTmuxError({ stderr: "dyld[123]: Library not loaded: /opt/homebrew/opt/libevent/lib/libevent.dylib" }).kind, "missing_library");
  assert.equal(classifyTmuxError({ stderr: "error while loading shared libraries: libevent-2.1.so.7: cannot open shared object file" }).kind, "missing_library");
  const proto = classifyTmuxError({ stderr: "protocol version mismatch (client 9, server 8)" });
  assert.equal(proto.kind, "protocol_mismatch");
  assert.equal(proto.clientVersion, 9);
  assert.equal(proto.serverVersion, 8);
  assert.equal(isTmuxControlFailure({ stderr: "protocol version mismatch (client 9, server 8)" }), true);
  assert.equal(isTmuxServerConfirmedGone({ stderr: "protocol version mismatch (client 9, server 8)" }), false);
  assert.equal(isTmuxServerConfirmedGone({ stderr: "no server running on /tmp/x.sock" }), true);
  assert.equal(isTmuxServerConfirmedGone({ code: "ENOENT", message: "spawn /missing/tmux ENOENT" }), false);

  // 2g. P449 user-error-translation never leaks raw paths or POSIX codes
  for (const sample of [
    { code: "TMUX_PRIVATE_BINARY_MISSING", message: "Bundled private tmux binary is missing: /Users/example/secret/tmux" },
    { code: "TMUX_PROTOCOL_MISMATCH", message: "protocol version mismatch (client 9, server 8)" },
    { code: "TMUX_WRONG_ARCHITECTURE", message: "Bad CPU type in executable: /opt/x/tmux" },
    { code: "TMUX_MISSING_LIBRARY", message: "dyld: Library not loaded: /opt/homebrew/lib/libevent.dylib" },
  ]) {
    const translated = classifyHostErrorForUser(sample);
    assert.ok(translated.standalone.length > 10);
    assert.doesNotMatch(translated.standalone, /\/Users\/|\/opt\/|ENOENT|ENOEXEC|dyld/);
    const formatted = formatHostActionError(sample, "Couldn't start Terminal");
    assert.doesNotMatch(formatted, /\/Users\/|\/opt\/|ENOENT|ENOEXEC|dyld/);
  }
});

// =============================================================================
// 3. Process Continuity Across Disconnect/Reconnect, Host Restart, Package
//    Replacement, Protocol-Mismatch Update & Failed Rollback + Privacy/Perms
// =============================================================================
test("3. Continuity: identical shell/job PID, start time, TTY & monotonic counter across reconnect, restart, package replacement, update & failed rollback", async (t) => {
  const root = makeShortTemp(t, "p881cont-");
  const homePath = join(root, "home");
  const configDir = join(root, "cfg");
  const socketRoot = join(root, "otx");
  const workDir = join(root, "work");
  const pkgV1 = join(root, "pkg-v1");
  const pkgV2 = join(root, "pkg-v2");
  for (const d of [homePath, configDir, socketRoot, workDir]) mkdirSync(d, { recursive: true });
  cpSync(join(REPO_ROOT, "host-service", "assets", "private-tmux"), join(pkgV1, "host-service", "assets", "private-tmux"), { recursive: true });
  cpSync(join(REPO_ROOT, "host-service", "assets", "private-tmux"), join(pkgV2, "host-service", "assets", "private-tmux"), { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: pkgV1 });
  const counterFile = join(workDir, "counter.log");
  const startCountFile = join(workDir, "starts.log");
  const jobScript = join(workDir, "counter-job.mjs");
  writeFileSync(
    jobScript,
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(startCountFile)}, "START_" + process.pid + "\\n");
let i = 1;
const tick = () => {
  appendFileSync(${JSON.stringify(counterFile)}, i + " " + process.pid + "\\n");
  i += 1;
};
tick();
setInterval(tick, 150);
`
  );

  const prevPath = process.env.PATH;
  const prevOverride = process.env.OYSTERUN_TMUX_COMMAND;
  const socketsToCleanup = [];
  let fgPid = null;
  try {
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    delete process.env.OYSTERUN_TMUX_COMMAND;

    const mgr1 = new TerminalSessionManager({
      packageRoot: pkgV1,
      configDir,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const started = await mgr1.startSession("alice", workDir);
    const rec1 = mgr1.getSessionRecord(started.terminal_id, "alice");
    socketsToCleanup.push(rec1.socketPath);

    // Verify 0700 directory permissions and 0600 file permissions
    assert.equal(statSync(socketRoot).mode & 0o077, 0, "~/.otx must be 0700");
    assert.equal(statSync(mgr1.socketRoot).mode & 0o077, 0, "Host socket dir must be 0700");
    assert.equal(statSync(mgr1.registryPath(rec1)).mode & 0o077, 0, ".terminal.json must be 0600");
    assert.equal(statSync(privateTmuxCacheRoot(socketRoot)).mode & 0o077, 0, "private-tmux cache root must be 0700");

    // Attach device 1, set in-memory sentinel + synthetic secret + launch foreground monotonic counter
    const dev1 = createFakeDevice();
    const client1 = await mgr1.attachClient(started.terminal_id, "alice", { cols: 100, rows: 24, sink: dev1.sink });
    const secretMarker = "P881_SYNTHETIC_SECRET_NEVER_PERSIST_99441";
    await client1.input(
      Buffer.from(`P881_SENTINEL="mem-only-7731"; export P881_SENTINEL; echo ${secretMarker}; ${process.execPath} ${jobScript}\r`, "utf8")
    );
    await waitFor("monotonic counter >= 2", () => {
      if (!existsSync(counterFile)) return false;
      const lines = readFileSync(counterFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
      return lines.length >= 2;
    });

    const queryTuple = async (mgr) => {
      const rec = mgr.getSessionRecord(started.terminal_id, "alice");
      const { stdout } = await mgr.runTmux(rec, [
        "display-message",
        "-p",
        "-t",
        rec.target,
        "#{pane_pid}|#{pane_tty}|#{pane_current_command}",
      ]);
      const [shellPidStr, tty, cmd] = String(stdout).trim().split("|");
      const shellPid = Number(shellPidStr);
      const lines = readFileSync(counterFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
      const [countStr, jobPidStr] = lines.at(-1).split(/\s+/);
      return {
        shellPid,
        shellStart: readProcStart(shellPid),
        tty,
        cmd,
        jobPid: Number(jobPidStr),
        jobStart: readProcStart(Number(jobPidStr)),
        counter: Number(countStr),
        starts: readFileSync(startCountFile, "utf8").trim().split(/\r?\n/).filter(Boolean).length,
      };
    };

    const baseline = await queryTuple(mgr1);
    fgPid = baseline.jobPid;
    assert.equal(baseline.starts, 1, "foreground job must start exactly once");
    assert.ok(baseline.shellPid > 1 && baseline.jobPid > 1);

    // 3a. Browser disconnect & reconnect
    client1.close("browser disconnected");
    await new Promise((r) => setTimeout(r, 300));
    const dev2 = createFakeDevice();
    const client2 = await mgr1.attachClient(started.terminal_id, "alice", { cols: 100, rows: 24, sink: dev2.sink });
    const afterReconnect = await queryTuple(mgr1);
    assert.equal(afterReconnect.shellPid, baseline.shellPid);
    assert.equal(afterReconnect.shellStart, baseline.shellStart);
    assert.equal(afterReconnect.tty, baseline.tty);
    assert.equal(afterReconnect.jobPid, baseline.jobPid);
    assert.equal(afterReconnect.jobStart, baseline.jobStart);
    assert.equal(afterReconnect.starts, 1, "no command replay on browser reconnect");
    assert.ok(afterReconnect.counter > baseline.counter, "counter continued while disconnected");
    client2.close("disconnect before host restart");

    // 3b. Host restart AND full package replacement (delete pkgV1 completely, launch from pkgV2!)
    rmSync(pkgV1, { recursive: true, force: true });
    assert.equal(existsSync(pkgV1), false, "old package completely replaced/removed");
    const mgr2 = new TerminalSessionManager({
      packageRoot: pkgV2,
      configDir,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const listedAfterReplace = await mgr2.listSessions("alice");
    assert.equal(listedAfterReplace.length, 1);
    assert.equal(listedAfterReplace[0].terminal_id, started.terminal_id);
    assert.equal(listedAfterReplace[0].process_running, true);
    const afterReplace = await waitFor("counter continues after package replacement", async () => {
      const tuple = await queryTuple(mgr2);
      return tuple.counter > afterReconnect.counter ? tuple : null;
    });
    assert.equal(afterReplace.shellPid, baseline.shellPid);
    assert.equal(afterReplace.shellStart, baseline.shellStart);
    assert.equal(afterReplace.tty, baseline.tty);
    assert.equal(afterReplace.jobPid, baseline.jobPid);
    assert.equal(afterReplace.jobStart, baseline.jobStart);
    assert.equal(afterReplace.starts, 1, "no command replay across Host restart + package replacement");
    assert.ok(afterReplace.counter > afterReconnect.counter);

    // 3c. Update to a package declaring a DIFFERENT protocol version (protocol 9) while
    //     retained protocol-8 client remains in ~/.otx/private-tmux/ -> still controls live tab!
    const pkgV3Proto9 = join(root, "pkg-v3-proto9");
    cpSync(join(pkgV2, "host-service", "assets", "private-tmux"), join(pkgV3Proto9, "host-service", "assets", "private-tmux"), { recursive: true });
    const v3ManifestPath = join(pkgV3Proto9, "host-service", "assets", "private-tmux", "manifest.json");
    const v3Manifest = JSON.parse(readFileSync(v3ManifestPath, "utf8"));
    v3Manifest.tmux_version = "4.0-sim";
    v3Manifest.protocol_version = 9;
    writeFileSync(v3ManifestPath, `${JSON.stringify(v3Manifest, null, 2)}\n`);

    const mgrProto9 = new TerminalSessionManager({
      packageRoot: pkgV3Proto9,
      configDir,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const listedProto9 = await mgrProto9.listSessions("alice");
    assert.equal(listedProto9.length, 1, "protocol-9 Host still reattaches protocol-8 tab via retained client");
    const afterUpdate = await queryTuple(mgrProto9);
    assert.equal(afterUpdate.shellPid, baseline.shellPid);
    assert.equal(afterUpdate.jobPid, baseline.jobPid);
    assert.equal(afterUpdate.starts, 1);

    // 3d. Simulated failed rollback: a second tab created under v3 (proto 9 key retained)
    //     survives rolling back to pkgV2 (proto 8), AND both tabs keep their exact live processes!
    const tab2 = await mgrProto9.startSession("alice", workDir, { createNew: true });
    const tab2Rec = mgrProto9.getSessionRecord(tab2.terminal_id, "alice");
    socketsToCleanup.push(tab2Rec.socketPath);
    assert.match(tab2Rec.tmuxRuntimeKey, /^4\.0-sim-p9-/);
    const mgrRolledBack = new TerminalSessionManager({
      packageRoot: pkgV2,
      configDir,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const listedAfterRollback = await mgrRolledBack.listSessions("alice");
    assert.equal(listedAfterRollback.length, 2, "both v1 and v3 tabs survive failed rollback via retained runtimes");
    const afterRollback = await queryTuple(mgrRolledBack);
    assert.equal(afterRollback.shellPid, baseline.shellPid);
    assert.equal(afterRollback.jobPid, baseline.jobPid);
    assert.equal(afterRollback.starts, 1);

    // 3e. Incompatible client (forced protocol_mismatch): NEVER deletes registry or socket or marks exited!
    const mgrIncompat = new TerminalSessionManager({
      packageRoot: pkgV2,
      configDir,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
      execFileFn: async () => {
        const err = new Error("protocol version mismatch (client 99, server 8)");
        err.stderr = "protocol version mismatch (client 99, server 8)";
        throw err;
      },
    });
    await mgrIncompat.initialize();
    assert.equal(existsSync(rec1.socketPath), true, "protocol_mismatch must NOT unlink live socket");
    assert.equal(existsSync(mgrIncompat.registryPath(rec1)), true, "protocol_mismatch must NOT delete live .terminal.json");
    assert.ok(mgrIncompat.getSessionRecord(started.terminal_id, "alice"), "protocol_mismatch preserves live session record");
    await assert.rejects(
      () => mgrIncompat.closeSession(started.terminal_id, "alice"),
      /protocol version mismatch/i
    );
    assert.equal(existsSync(rec1.socketPath), true, "failed close on protocol_mismatch must NOT orphan live socket");
    assert.equal(existsSync(mgrIncompat.registryPath(rec1)), true, "failed close on protocol_mismatch must NOT delete metadata");

    // 3f. Stop counter job with Ctrl+C inside same shell, verify in-memory P881_SENTINEL survived EVERY transition!
    const devFinal = createFakeDevice();
    const clientFinal = await mgrRolledBack.attachClient(started.terminal_id, "alice", { cols: 100, rows: 24, sink: devFinal.sink });
    await clientFinal.input(Buffer.from("\x03"));
    await waitFor("job stopped", () => !isPidAlive(baseline.jobPid), 5_000);
    await clientFinal.input(Buffer.from("echo SENTINEL=$P881_SENTINEL\r"));
    await waitFor("in-memory sentinel echoed", () => devFinal.text().includes("SENTINEL=mem-only-7731"));

    // 3g. Zero plaintext terminal content stored anywhere under ~/.otx/
    const walkJsonFiles = (dir) => {
      const out = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkJsonFiles(full));
        else if (entry.isFile() && entry.name.endsWith(".json")) out.push(full);
      }
      return out;
    };
    const jsonFiles = walkJsonFiles(socketRoot);
    assert.ok(jsonFiles.length >= 2);
    for (const file of jsonFiles) {
      const content = readFileSync(file, "utf8");
      assert.equal(content.includes(secretMarker), false, `plaintext terminal secret leaked into ${file}`);
    }

    // 3h. Normal exit negative: typing exit removes tab cleanly
    await clientFinal.input(Buffer.from("exit 0\r"));
    await waitFor("tab 1 auto-closed on exit", async () => {
      const remaining = await mgrRolledBack.listSessions("alice");
      return remaining.every((item) => item.terminal_id !== started.terminal_id);
    }, 8_000);
    assert.equal(existsSync(rec1.socketPath), false);
    await mgrRolledBack.closeSession(tab2.terminal_id, "alice");
  } finally {
    process.env.PATH = prevPath;
    if (prevOverride !== undefined) process.env.OYSTERUN_TMUX_COMMAND = prevOverride;
    if (fgPid && isPidAlive(fgPid)) {
      try { process.kill(fgPid, "SIGKILL"); } catch {}
    }
    for (const sock of socketsToCleanup) killSocketBestEffort(bundled.binaryPath, sock);
  }
});

// =============================================================================
// 4. Legacy External tmux Coexistence & Unowned Socket Safety (Contract 3)
// =============================================================================
test("4. Legacy external tmux session is adopted/controlled when ownership proven; unowned legacy socket is never adopted or killed", async (t) => {
  const root = makeShortTemp(t, "p881leg-");
  const homePath = join(root, "home");
  const defaultCfg = join(homePath, ".oysterun");
  const socketRoot = join(homePath, ".otx");
  for (const d of [homePath, defaultCfg, socketRoot]) mkdirSync(d, { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  const ownedSock = join(socketRoot, "aa11bb22.sock");
  const unownedSock = join(socketRoot, "cc33dd44.sock");

  try {
    // Spawn an owned pre-P451/pre-P881 legacy socket matching defaultCfg (inherited Host env)
    const r1 = spawnSync(
      bundled.binaryPath,
      ["-f", "/dev/null", "-S", ownedSock, "new-session", "-d", "-s", "oysterm-aa11bb22", "/bin/sh", "-c", "sleep 120"],
      {
        encoding: "utf8",
        env: { ...process.env, OYSTERUN_CONFIG_DIR: defaultCfg, OYSTERUN_TERMINAL_OWNER_ID: "alice" },
      }
    );
    assert.equal(r1.status, 0, r1.stderr);

    // Spawn an unowned socket (different config dir / foreign)
    const r2 = spawnSync(
      bundled.binaryPath,
      ["-f", "/dev/null", "-S", unownedSock, "new-session", "-d", "-s", "oysterm-cc33dd44", "/bin/sh", "-c", "sleep 120"],
      {
        encoding: "utf8",
        env: { ...process.env, OYSTERUN_CONFIG_DIR: join(root, "foreign-host") },
      }
    );
    assert.equal(r2.status, 0, r2.stderr);

    const mgr = new TerminalSessionManager({
      packageRoot: REPO_ROOT,
      configDir: defaultCfg,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const listed = await mgr.listSessions("alice");
    assert.equal(listed.length, 1, "only provably owned legacy socket adopted");
    assert.equal(mgr.getSessionRecord(listed[0].terminal_id, "alice").socketPath, ownedSock);

    // Scoped cleanup of defaultCfg ends owned adopted legacy socket AND leaves unowned socket alive!
    const cleanup = removeHostTerminals({
      configDir: defaultCfg,
      homePath,
      packageRoot: REPO_ROOT,
      prunePrivateTmux: true,
    });
    assert.equal(cleanup.removed, true);
    assert.equal(cleanup.ended_servers, 1);
    assert.equal(existsSync(ownedSock), false, "adopted owned legacy socket must be cleaned on uninstall (I05 fix)");
    const unownedAlive = spawnSync(bundled.binaryPath, ["-f", "/dev/null", "-S", unownedSock, "has-session"], { encoding: "utf8" });
    assert.equal(unownedAlive.status, 0, "unowned legacy socket must NEVER be terminated");
  } finally {
    killSocketBestEffort(bundled.binaryPath, ownedSock);
    killSocketBestEffort(bundled.binaryPath, unownedSock);
  }
});

// =============================================================================
// 5. Scoped Uninstall: Sibling Hosts A/B, Busy vs Idle, User Personal tmux,
//    Rollback-Pinned Runtime Protection & Fail-Loud on Control Error (MCU-07)
// =============================================================================
test("5. Scoped uninstall removes only idle/owned Host A resources; preserves busy jobs, Host B, user tmux, ~/.tmux.conf, rollback keys & fails loud on control error", async (t) => {
  const root = makeShortTemp(t, "p881un-");
  const homePath = join(root, "home");
  const cfgA = join(root, "host-a");
  const cfgB = join(root, "host-b");
  const socketRoot = join(homePath, ".otx");
  for (const d of [homePath, cfgA, cfgB, socketRoot]) mkdirSync(d, { recursive: true });

  const userTmuxConf = join(homePath, ".tmux.conf");
  writeFileSync(userTmuxConf, "# personal user config\nset -g status-left 'MINE'\n");
  const personalSock = join(root, "personal-user.sock");

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  const socketsToCleanup = [personalSock];

  const prevPath = process.env.PATH;
  const prevOverride = process.env.OYSTERUN_TMUX_COMMAND;
  try {
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    delete process.env.OYSTERUN_TMUX_COMMAND;

    // Start user's own personal tmux server
    const pRes = spawnSync(
      bundled.binaryPath,
      ["-f", "/dev/null", "-S", personalSock, "new-session", "-d", "-s", "personal", "/bin/sh"],
      { encoding: "utf8" }
    );
    assert.equal(pRes.status, 0, pRes.stderr);

    // Start Host A (idle tab + busy tab running sleep 120) and Host B (live tab)
    const mgrA = new TerminalSessionManager({ packageRoot: REPO_ROOT, configDir: cfgA, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
    const mgrB = new TerminalSessionManager({ packageRoot: REPO_ROOT, configDir: cfgB, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });

    const aIdle = await mgrA.startSession("alice", root);
    const aBusy = await mgrA.startSession("alice", root, { createNew: true });
    const bLive = await mgrB.startSession("alice", root);

    const aIdleRec = mgrA.getSessionRecord(aIdle.terminal_id, "alice");
    const aBusyRec = mgrA.getSessionRecord(aBusy.terminal_id, "alice");
    const bLiveRec = mgrB.getSessionRecord(bLive.terminal_id, "alice");
    socketsToCleanup.push(aIdleRec.socketPath, aBusyRec.socketPath, bLiveRec.socketPath);

    // Make aBusy genuinely busy with a foreground process
    await mgrA.runTmux(aBusyRec, ["send-keys", "-t", aBusyRec.target, "sleep 120", "C-m"]);
    await waitFor("Host A tab 2 busy", async () => {
      const info = await mgrA.refreshSession(aBusy.terminal_id, "alice");
      return info?.process_running === true;
    });

    // Plant two extra retained cache entries in ~/.otx/private-tmux/:
    // one rollback-pinned key (must stay!) and one orphaned unused key (must be pruned!)
    const rollbackKey = "3.7-p8-rollbackpin1";
    const orphanKey = "3.6-p8-orphanunused";
    const targetKey = privateTmuxTargetKey();
    for (const key of [rollbackKey, orphanKey]) {
      const d = join(privateTmuxCacheRoot(socketRoot), targetKey, key, "bin");
      mkdirSync(d, { recursive: true, mode: 0o700 });
      writeFileSync(join(d, "tmux"), "stub", { mode: 0o755 });
    }

    // 5a. Scoped idle-only cleanup on Host A (preserveBusy: true, prunePrivateTmux: true)
    const idleResult = removeHostTerminals({
      configDir: cfgA,
      homePath,
      packageRoot: REPO_ROOT,
      preserveBusy: true,
      prunePrivateTmux: true,
      protectedRuntimeKeys: [rollbackKey],
    });
    assert.equal(idleResult.ended_servers, 1, "only idle Host A tab ended");
    assert.equal(idleResult.preserved_busy, 1, "busy Host A tab preserved");
    assert.equal(idleResult.removed, false, "Host A folder preserved while busy tab remains");
    assert.equal(existsSync(aIdleRec.socketPath), false, "idle socket removed");
    assert.equal(existsSync(aBusyRec.socketPath), true, "busy socket intact");
    assert.ok(idleResult.pruned_private_tmux.removed_keys.includes(orphanKey), "orphan private-tmux pruned");
    assert.ok(idleResult.pruned_private_tmux.kept_keys.includes(rollbackKey), "rollback-pinned key preserved");
    assert.ok(idleResult.pruned_private_tmux.kept_keys.includes(bundled.runtimeKey), "active shared runtime preserved");

    // Prove Host A busy, Host B live, and personal user tmux all accept fresh commands!
    assert.equal(
      spawnSync(bundled.binaryPath, ["-f", "/dev/null", "-S", bLiveRec.socketPath, "send-keys", "-t", bLiveRec.target, "echo B_ALIVE", "C-m"]).status,
      0
    );
    assert.equal(
      spawnSync(bundled.binaryPath, ["-f", "/dev/null", "-S", personalSock, "send-keys", "-t", "personal", "echo USER_ALIVE", "C-m"]).status,
      0
    );
    assert.equal(readFileSync(userTmuxConf, "utf8").includes("MINE"), true, "user ~/.tmux.conf untouched");

    // 5b. Fail-loud on control error (protocol_mismatch): never unlinks live socket or removes hostRoot!
    assert.throws(
      () =>
        removeHostTerminals({
          configDir: cfgA,
          homePath,
          packageRoot: REPO_ROOT,
          spawn: () => ({ status: 1, stdout: "", stderr: "protocol version mismatch (client 9, server 8)" }),
        }),
      /protocol_mismatch/
    );
    assert.equal(existsSync(aBusyRec.socketPath), true, "control failure must NOT delete live socket");

    // 5c. Full Host A uninstall under stripped PATH (zero system tmux needed!)
    const fullA = removeHostTerminals({
      configDir: cfgA,
      homePath,
      packageRoot: REPO_ROOT,
      prunePrivateTmux: true,
      protectedRuntimeKeys: [rollbackKey],
    });
    assert.equal(fullA.removed, true);
    assert.equal(fullA.ended_servers, 1);
    assert.equal(existsSync(join(socketRoot, "hosts", hostSocketKey(cfgA))), false);
    assert.equal(existsSync(join(socketRoot, "hosts", hostSocketKey(cfgB))), true, "Host B untouched");
    assert.ok(fullA.pruned_private_tmux.kept_keys.includes(bundled.runtimeKey), "shared runtime kept while Host B uses it");

    // 5d. Full Host B uninstall with no rollback pin -> shared runtime copy finally pruned, user tmux still alive!
    const fullB = removeHostTerminals({
      configDir: cfgB,
      homePath,
      packageRoot: REPO_ROOT,
      prunePrivateTmux: true,
      listRunningCommandLines: () => [],
    });
    assert.equal(fullB.removed, true);
    assert.equal(fullB.ended_servers, 1);
    assert.ok(fullB.pruned_private_tmux.removed_keys.includes(bundled.runtimeKey), "unreferenced runtime pruned when last Host uninstalls");
    assert.equal(existsSync(privateTmuxCacheRoot(socketRoot)), false, "empty private-tmux cache dir removed");
    assert.equal(
      spawnSync(bundled.binaryPath, ["-f", "/dev/null", "-S", personalSock, "has-session"]).status,
      0,
      "user's own personal tmux server remains alive after all Hosts uninstall"
    );
    assert.equal(readFileSync(userTmuxConf, "utf8").includes("MINE"), true);
  } finally {
    process.env.PATH = prevPath;
    if (prevOverride !== undefined) process.env.OYSTERUN_TMUX_COMMAND = prevOverride;
    for (const sock of socketsToCleanup) killSocketBestEffort(bundled.binaryPath, sock);
  }
});

// =============================================================================
// 6. Uninstall Script & Packaging Contract Audit
// =============================================================================
test("6. uninstall_oysterun_launch_agents.sh uses bundled --package-root, --preserve-busy, and never resolves PATH tmux", () => {
  const script = readFileSync(join(REPO_ROOT, "tool_scripts", "uninstall_oysterun_launch_agents.sh"), "utf8");
  assert.doesNotMatch(script, /resolve_command_path\s+tmux/, "uninstall script must never search PATH for tmux");
  assert.match(script, /--package-root\s+"\$\{ROOT_DIR\}"/, "uninstall script must pass --package-root");
  assert.match(script, /--preserve-busy/, "uninstall script must pass --preserve-busy");
  assert.match(script, /--prune-private-tmux/, "uninstall script must prune unused private tmux cache copies");

  const macBuild = readFileSync(join(REPO_ROOT, "tool_scripts", "build_macos_desktop_app.sh"), "utf8");
  assert.match(macBuild, /BUNDLED_TMUX_BIN=/);
  assert.match(macBuild, /otool -L "\$\{BUNDLED_TMUX_BIN\}"/);
  assert.match(macBuild, /\$\{RUNTIME_DIR\}\/bin\/tmux/, "must forbid placing tmux in runtime/bin/");

  const restartRunner = readFileSync(join(REPO_ROOT, "tool_scripts", "oysterun_update_restart_runner.mjs"), "utf8");
  assert.match(restartRunner, /preparePreP881RollbackTmuxCompat/);
  assert.match(restartRunner, /buildRollbackHostEnv/);
  const installer = readFileSync(join(REPO_ROOT, "tool_scripts", "install_oysterun_update.mjs"), "utf8");
  assert.match(installer, /preparePreP881RollbackTmuxCompat/);
});

// =============================================================================
// 7. Fix-r2 #1: Shipped Uninstall Entry & CLI Busy/Uncertain Job Preservation
// =============================================================================
test("7. Fix-r2 #1: shipped uninstall CLI args preserve busy foreground jobs & uncertain pane queries while cleaning stopped/idle Hosts", async (t) => {
  const root = makeShortTemp(t, "p881f1-");
  const homePath = join(root, "home");
  const cfgA = join(root, "host-a");
  const cfgStopped = join(root, "host-stopped");
  const cfgB = join(root, "host-b");
  const socketRoot = join(homePath, ".otx");
  for (const d of [homePath, cfgA, cfgStopped, cfgB, socketRoot]) mkdirSync(d, { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  const cliScript = join(REPO_ROOT, "host-service", "cli", "remove-host-terminals.mjs");
  const socketsToCleanup = [];

  try {
    // 7a. Running Host A (idle tab + busy node/sleep job) and sibling Host B
    const mgrA = new TerminalSessionManager({ packageRoot: REPO_ROOT, configDir: cfgA, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
    const mgrB = new TerminalSessionManager({ packageRoot: REPO_ROOT, configDir: cfgB, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });

    const aIdle = await mgrA.startSession("alice", root);
    const aBusy = await mgrA.startSession("alice", root, { createNew: true });
    const bLive = await mgrB.startSession("alice", root);
    const aIdleRec = mgrA.getSessionRecord(aIdle.terminal_id, "alice");
    const aBusyRec = mgrA.getSessionRecord(aBusy.terminal_id, "alice");
    const bLiveRec = mgrB.getSessionRecord(bLive.terminal_id, "alice");
    socketsToCleanup.push(aIdleRec.socketPath, aBusyRec.socketPath, bLiveRec.socketPath);

    await mgrA.runTmux(aBusyRec, ["send-keys", "-t", aBusyRec.target, "sleep 120", "C-m"]);
    await waitFor("Host A tab 2 busy", async () => {
      const info = await mgrA.refreshSession(aBusy.terminal_id, "alice");
      return info?.process_running === true;
    });
    const busyPanePid = Number(
      execFileSync(bundled.binaryPath, ["-f", "/dev/null", "-S", aBusyRec.socketPath, "display-message", "-p", "-t", aBusyRec.target, "#{pane_pid}"], {
        encoding: "utf8",
      }).trim()
    );
    assert.ok(Number.isInteger(busyPanePid) && isPidAlive(busyPanePid));

    // Extract the exact flags from tool_scripts/uninstall_oysterun_launch_agents.sh
    const uninstallScript = readFileSync(join(REPO_ROOT, "tool_scripts", "uninstall_oysterun_launch_agents.sh"), "utf8");
    const fnMatch = /remove_stack_host_terminals\(\)\s*\{([\s\S]*?)\n\}/.exec(uninstallScript);
    assert.ok(fnMatch, "remove_stack_host_terminals must exist in uninstall script");
    assert.match(fnMatch[1], /--preserve-busy/);
    assert.match(fnMatch[1], /--prune-private-tmux/);

    // Invoke remove-host-terminals.mjs WITHOUT --preserve-busy (proving CLI safe default!)
    const cliDefaultRun = spawnSync(
      process.execPath,
      [cliScript, "--config-dir", cfgA, "--home", homePath, "--package-root", REPO_ROOT, "--prune-private-tmux"],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homePath } }
    );
    assert.equal(cliDefaultRun.status, 0, cliDefaultRun.stderr);
    assert.equal(existsSync(aIdleRec.socketPath), false, "idle server ended");
    assert.equal(existsSync(aBusyRec.socketPath), true, "busy server preserved by CLI safe default");
    assert.equal(isPidAlive(busyPanePid), true, "busy foreground job PID survived");
    assert.equal(
      spawnSync(bundled.binaryPath, ["-f", "/dev/null", "-S", bLiveRec.socketPath, "has-session"]).status,
      0,
      "sibling Host B untouched"
    );

    // Invoke with exact shipped flags (--preserve-busy --prune-private-tmux) -> still preserves busy job!
    const cliShippedRun = spawnSync(
      process.execPath,
      [cliScript, "--config-dir", cfgA, "--home", homePath, "--package-root", REPO_ROOT, "--preserve-busy", "--prune-private-tmux"],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homePath } }
    );
    assert.equal(cliShippedRun.status, 0, cliShippedRun.stderr);
    assert.equal(existsSync(aBusyRec.socketPath), true, "shipped uninstall flags preserve busy server");
    assert.equal(isPidAlive(busyPanePid), true, "busy foreground job PID survived shipped uninstall flags");

    // 7b. Stopped Host (stale folder, no live servers) -> cleanly removed by shipped CLI args!
    const stoppedRoot = join(socketRoot, "hosts", hostSocketKey(cfgStopped));
    mkdirSync(stoppedRoot, { recursive: true });
    writeFileSync(join(stoppedRoot, "stale.terminal.json"), "{}");
    const cliStoppedRun = spawnSync(
      process.execPath,
      [cliScript, "--config-dir", cfgStopped, "--home", homePath, "--package-root", REPO_ROOT, "--preserve-busy", "--prune-private-tmux"],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: homePath } }
    );
    assert.equal(cliStoppedRun.status, 0, cliStoppedRun.stderr);
    assert.equal(existsSync(stoppedRoot), false, "stopped Host folder cleanly removed");
    assert.equal(existsSync(aBusyRec.socketPath), true, "Host A busy server still intact");

    // 7c. Failed pane query (Permission denied, lost server connection, malformed output):
    //     NEVER kills uncertain server and defers cache pruning!
    for (const fakePaneResponse of [
      { status: 1, stdout: "", stderr: "error connecting to /tmp/example (Permission denied)" },
      { status: 1, stdout: "", stderr: "lost server connection" },
      { status: 0, stdout: "", stderr: "" },
    ]) {
      let killCalled = false;
      const uncertainRes = removeHostTerminals({
        configDir: cfgA,
        homePath,
        packageRoot: REPO_ROOT,
        preserveBusy: true,
        prunePrivateTmux: true,
        spawn: (_cmd, args) => {
          if (args.includes("kill-server")) {
            killCalled = true;
            return { status: 0, stdout: "", stderr: "" };
          }
          if (args.includes("list-panes")) {
            return fakePaneResponse;
          }
          return { status: 0, stdout: "", stderr: "" };
        },
      });
      assert.equal(killCalled, false, `failed/uncertain list-panes must NEVER call kill-server (${fakePaneResponse.stderr || "empty"})`);
      assert.equal(uncertainRes.preserved_busy, 1);
      assert.equal(uncertainRes.preserved_uncertain, 1);
      assert.equal(uncertainRes.removed, false);
      assert.equal(uncertainRes.pruning_deferred, true);
      assert.equal(existsSync(aBusyRec.socketPath), true);
    }
  } finally {
    for (const sock of socketsToCleanup) killSocketBestEffort(bundled.binaryPath, sock);
  }
});

// =============================================================================
// 8. Fix-r2 #2: No False Terminal Closure or Metadata Deletion on Ambiguous Errors
// =============================================================================
test("8. Fix-r2 #2: Permission denied, connection loss, and protocol mismatch never close terminal, delete metadata, or report success", async (t) => {
  const root = makeShortTemp(t, "p881f2-");
  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });

  // 8a. Error classification audit: generic "error connecting to" is NOT server_gone
  assert.equal(classifyTmuxError({ stderr: "error connecting to /tmp/a.sock (Permission denied)" }).kind, "permission_denied");
  assert.equal(classifyTmuxError({ stderr: "error connecting to /tmp/a.sock (Operation not permitted)" }).kind, "permission_denied");
  assert.equal(classifyTmuxError({ stderr: "error connecting to /tmp/a.sock (Resource temporarily unavailable)" }).kind, "command_failed");
  assert.equal(classifyTmuxError({ stderr: "lost server connection" }).kind, "command_failed");
  assert.equal(isTmuxServerConfirmedGone({ stderr: "error connecting to /tmp/a.sock (Permission denied)" }), false);
  assert.equal(isTmuxServerConfirmedGone({ stderr: "lost server connection" }), false);
  assert.equal(isTmuxServerConfirmedGone({ stderr: "no server running on /tmp/a.sock" }), true);
  assert.equal(isTmuxServerConfirmedGone({ stderr: "error connecting to /tmp/a.sock (No such file or directory)" }), true);
  assert.equal(isTmuxServerConfirmedGone({ stderr: "error connecting to /tmp/a.sock (Connection refused)" }), true);

  // 8b. Controlled closeSession() + refreshSession() on real private tmux server with injected errors
  for (const [stderr, expectedKind] of [
    ["lost server connection", "command_failed"],
    ["error connecting to /tmp/example (Permission denied)", "permission_denied"],
    ["protocol version mismatch (client 8, server 9)", "protocol_mismatch"],
  ]) {
    const caseDir = join(root, expectedKind);
    mkdirSync(caseDir, { recursive: true });
    const mgr = new TerminalSessionManager({
      packageRoot: REPO_ROOT,
      homePath: caseDir,
      configDir: join(caseDir, "host"),
      socketRoot: join(caseDir, ".otx"),
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const started = await mgr.startSession("alice", caseDir);
    const rec = mgr.getSessionRecord(started.terminal_id, "alice");
    const reg = mgr.registryPath(rec);
    const query = (...args) =>
      execFileSync(rec.tmuxCommand, ["-f", "/dev/null", "-S", rec.socketPath, ...args], { encoding: "utf8" }).trim();
    const pidBefore = query("display-message", "-p", "#{pane_pid}");
    const originalRunTmux = mgr.runTmux.bind(mgr);
    const injectedErr = Object.assign(new Error(stderr), { code: 1, stderr });

    try {
      // First inject during refreshSession() -> must NOT mark failed or drop active session!
      mgr.runTmux = async (s, args) => {
        if (args[0] === "list-panes") throw injectedErr;
        return originalRunTmux(s, args);
      };
      const refreshed = await mgr.refreshSession(rec.id, "alice");
      assert.equal(refreshed.state, "running", `refreshSession must stay running on ${stderr}`);
      assert.equal(existsSync(reg), true, `refreshSession must preserve metadata on ${stderr}`);

      // Now inject during closeSession() (matching Verifier control.mjs) -> must throw, retain metadata & live PID!
      mgr.runTmux = async (s, args) => {
        if (args[0] === "kill-session") {
          renameSync(rec.socketPath, `${rec.socketPath}.bk`);
          throw injectedErr;
        }
        return originalRunTmux(s, args);
      };
      let closeOutcome = "unexpected_success";
      try {
        await mgr.closeSession(rec.id, "alice");
      } catch (err) {
        closeOutcome = "threw";
        assert.equal(classifyTmuxError(err).kind, expectedKind);
      }
      renameSync(`${rec.socketPath}.bk`, rec.socketPath);
      assert.equal(closeOutcome, "threw", `closeSession MUST throw on ${stderr}`);
      assert.equal(existsSync(reg), true, `closeSession MUST keep metadata on ${stderr}`);
      assert.equal(rec.state, "running", `closeSession MUST restore retryable running state on ${stderr}`);
      assert.equal(query("display-message", "-p", "#{pane_pid}"), pidBefore, `live pane PID must survive ${stderr}`);

      // Cleanup failure check (host-terminal-cleanup.mjs kill-server error preserves socket & metadata!)
      assert.throws(
        () =>
          removeHostTerminals({
            configDir: join(caseDir, "host"),
            homePath: caseDir,
            packageRoot: REPO_ROOT,
            preserveBusy: false,
            spawn: () => ({ status: 1, stdout: "", stderr }),
          }),
        new RegExp(expectedKind)
      );
      assert.equal(existsSync(rec.socketPath), true, `cleanup error (${stderr}) must NOT unlink live socket`);
      assert.equal(existsSync(reg), true, `cleanup error (${stderr}) must NOT delete metadata`);
    } finally {
      mgr.runTmux = originalRunTmux;
      if (existsSync(`${rec.socketPath}.bk`)) renameSync(`${rec.socketPath}.bk`, rec.socketPath);
      killSocketBestEffort(bundled.binaryPath, rec.socketPath);
      rmSync(reg, { force: true });
    }
  }
});

// =============================================================================
// 9. Fix-r2 #3: Safe Cache Pruning Under Failed ps, Unreadable Metadata, or Absent Target
// =============================================================================
test("9. Fix-r2 #3: cache pruning fails closed (deferred) when ps fails or sibling metadata is unreadable, and prunes cleanly once inspection succeeds", async (t) => {
  const root = makeShortTemp(t, "p881f3-");
  const homePath = join(root, "home");
  const cfgB = join(root, "host-b");
  const cfgAbsent = join(root, "host-absent");
  const socketRoot = join(homePath, ".otx");
  for (const d of [homePath, cfgB, socketRoot]) mkdirSync(d, { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  const mgrB = new TerminalSessionManager({ packageRoot: REPO_ROOT, configDir: cfgB, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
  let bRec = null;

  try {
    const bStart = await mgrB.startSession("alice", root);
    bRec = mgrB.getSessionRecord(bStart.terminal_id, "alice");
    const bMetaPath = mgrB.registryPath(bRec);
    const originalMetaText = readFileSync(bMetaPath, "utf8");
    const bPanePid = execFileSync(bundled.binaryPath, ["-f", "/dev/null", "-S", bRec.socketPath, "display-message", "-p", "#{pane_pid}"], {
      encoding: "utf8",
    }).trim();
    assert.equal(existsSync(bRec.tmuxCommand), true, "Host B cached runtime exists before pruning");

    // Plant an unused orphan runtime to prove positive-inspection pruning still works afterward.
    const orphanKey = "3.5-p8-orphan-f3";
    const orphanDir = join(privateTmuxCacheRoot(socketRoot), privateTmuxTargetKey(), orphanKey, "bin");
    mkdirSync(orphanDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(orphanDir, "tmux"), "stub", { mode: 0o755 });

    // 9a. Exact Verifier adjacent.mjs scenario: corrupt Host B metadata AND strip PATH so ps fails,
    //     then call removeHostTerminals on absent Host A.
    writeFileSync(bMetaPath, "{");
    const prevPath = process.env.PATH;
    let combinedRes;
    try {
      process.env.PATH = root;
      combinedRes = removeHostTerminals({
        configDir: cfgAbsent,
        homePath,
        preserveBusy: true,
        prunePrivateTmux: true,
      });
    } finally {
      process.env.PATH = prevPath;
    }
    assert.equal(combinedRes.pruning_deferred, true);
    assert.equal(combinedRes.pruned_private_tmux.pruningDeferred, true);
    assert.deepEqual(combinedRes.pruned_private_tmux.removed_keys, []);
    assert.ok(combinedRes.pruned_private_tmux.reasons.includes("unreadable_terminal_metadata"));
    assert.ok(combinedRes.pruned_private_tmux.reasons.includes("process_inspection_failed"));
    assert.equal(existsSync(bRec.tmuxCommand), true, "Host B active runtime MUST survive combined failure");
    assert.equal(existsSync(orphanDir), true, "zero deletions when pruning is deferred");

    // 9b. Unreadable metadata ALONE (working ps) -> still defers pruning!
    const metaOnlyRes = pruneUnusedPrivateTmuxRuntimes({ sharedSocketRoot: socketRoot });
    assert.equal(metaOnlyRes.pruningDeferred, true);
    assert.deepEqual(metaOnlyRes.removed_keys, []);
    assert.ok(metaOnlyRes.reasons.includes("unreadable_terminal_metadata"));
    assert.equal(existsSync(bRec.tmuxCommand), true);

    // 9c. Failed ps ALONE (valid metadata) -> still defers pruning!
    writeFileSync(bMetaPath, originalMetaText);
    const psOnlyRes = pruneUnusedPrivateTmuxRuntimes({
      sharedSocketRoot: socketRoot,
      listRunningCommandLines: () => {
        throw new Error("ps unavailable");
      },
    });
    assert.equal(psOnlyRes.pruningDeferred, true);
    assert.deepEqual(psOnlyRes.removed_keys, []);
    assert.ok(psOnlyRes.reasons.includes("process_inspection_failed"));
    assert.equal(existsSync(bRec.tmuxCommand), true);

    // 9d. Positive inspection succeeds (valid metadata + working ps) -> orphan pruned, Host B kept!
    const retryRes = removeHostTerminals({
      configDir: cfgAbsent,
      homePath,
      preserveBusy: true,
      prunePrivateTmux: true,
    });
    assert.equal(retryRes.pruning_deferred, false);
    assert.equal(retryRes.pruned_private_tmux.pruningDeferred, false);
    assert.ok(retryRes.pruned_private_tmux.removed_keys.includes(orphanKey), "orphan pruned once inspection succeeds");
    assert.ok(retryRes.pruned_private_tmux.kept_keys.includes(bRec.tmuxRuntimeKey), "Host B runtime still kept");
    assert.equal(existsSync(bRec.tmuxCommand), true);
    assert.equal(
      execFileSync(bundled.binaryPath, ["-f", "/dev/null", "-S", bRec.socketPath, "display-message", "-p", "#{pane_pid}"], {
        encoding: "utf8",
      }).trim(),
      bPanePid
    );
  } finally {
    if (bRec) killSocketBestEffort(bundled.binaryPath, bRec.socketPath);
  }
});

// =============================================================================
// 10. Fix-r2 #4: Authentic Pre-P881 Rollback Compatibility Across Two Generations
//     on Stripped User PATH (Zero System tmux, Zero User PATH Exposure)
// =============================================================================
test("10. Fix-r2 #4: rolling back to actual pre-P881 manager on stripped PATH keeps two P881 generations listed & accessible without exposing tmux on user PATH", async (t) => {
  const root = makeShortTemp(t, "p881f4-");
  const homePath = join(root, "home");
  const configDir = join(root, "host-a");
  const socketRoot = join(homePath, ".otx");
  const localBin = join(homePath, ".local", "bin");
  for (const d of [homePath, configDir, socketRoot, localBin]) mkdirSync(d, { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  const socketsToCleanup = [];
  const prevPath = process.env.PATH;
  const prevOverride = process.env.OYSTERUN_TMUX_COMMAND;

  try {
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    delete process.env.OYSTERUN_TMUX_COMMAND;

    // Create two distinct P881 package generations (gen1: 3.8a-p8, gen2: 3.8b-sim-p8)
    const pkgGen1 = join(root, "pkg-gen1");
    const pkgGen2 = join(root, "pkg-gen2");
    const pkgPreP881 = join(root, "pkg-pre-p881");
    for (const pkg of [pkgGen1, pkgGen2]) {
      cpSync(join(REPO_ROOT, "host-service", "assets", "private-tmux"), join(pkg, "host-service", "assets", "private-tmux"), { recursive: true });
    }
    const gen2ManifestPath = join(pkgGen2, "host-service", "assets", "private-tmux", "manifest.json");
    const gen2Manifest = JSON.parse(readFileSync(gen2ManifestPath, "utf8"));
    gen2Manifest.tmux_version = "3.8b-gen2";
    writeFileSync(gen2ManifestPath, `${JSON.stringify(gen2Manifest, null, 2)}\n`);

    // Extract ACTUAL pre-P881 terminal-session-manager.mjs (base ccd5c6fa3f387a176b678abb16e59233dccfd276)
    mkdirSync(join(pkgPreP881, "host-service"), { recursive: true });
    const preP881Base = "ccd5c6fa3f387a176b678abb16e59233dccfd276";
    for (const file of ["terminal-session-manager.mjs", "terminal-bash-init.sh"]) {
      const content = execFileSync("/usr/bin/git", ["-C", REPO_ROOT, "show", `${preP881Base}:host-service/${file}`]);
      writeFileSync(join(pkgPreP881, "host-service", file), content);
    }

    // Start Tab 1 under Gen 1, then Tab 2 under Gen 2 (both with live foreground sleep jobs)
    const mgrGen1 = new TerminalSessionManager({ packageRoot: pkgGen1, configDir, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
    const tab1 = await mgrGen1.startSession("alice", root);
    const rec1 = mgrGen1.getSessionRecord(tab1.terminal_id, "alice");
    socketsToCleanup.push(rec1.socketPath);
    await mgrGen1.runTmux(rec1, ["send-keys", "-t", rec1.target, "sleep 120", "C-m"]);

    const mgrGen2 = new TerminalSessionManager({ packageRoot: pkgGen2, configDir, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
    const tab2 = await mgrGen2.startSession("alice", root, { createNew: true });
    const rec2 = mgrGen2.getSessionRecord(tab2.terminal_id, "alice");
    socketsToCleanup.push(rec2.socketPath);
    assert.notEqual(rec1.tmuxRuntimeKey, rec2.tmuxRuntimeKey, "two distinct executable generations retained");
    await mgrGen2.runTmux(rec2, ["send-keys", "-t", rec2.target, "sleep 120", "C-m"]);
    await waitFor("both tabs busy", async () => {
      const a = await mgrGen2.refreshSession(tab1.terminal_id, "alice");
      const b = await mgrGen2.refreshSession(tab2.terminal_id, "alice");
      return a?.process_running === true && b?.process_running === true;
    });

    const queryPane = async (rec) =>
      (await mgrGen2.runTmux(rec, ["display-message", "-p", "-t", rec.target, "#{pane_pid}|#{pane_tty}"])).stdout.trim();
    const before1 = await queryPane(rec1);
    const before2 = await queryPane(rec2);

    // Simulate failed update rolling back from P881 pkgGen2 -> pre-P881 pkgPreP881 (removing P881 package assets!)
    const compat = preparePreP881RollbackTmuxCompat({
      currentPackageRoot: pkgGen2,
      restoredPackageRoot: pkgPreP881,
      sharedSocketRoot: socketRoot,
      configDir,
    });
    assert.equal(compat.needed, true, "rollback to pre-P881 must prepare Host-internal rollback compat");
    assert.ok(compat.wrapperPath && existsSync(compat.wrapperPath));
    assert.ok(
      compat.compatDir.startsWith(realpathSync(privateTmuxCacheRoot(socketRoot))),
      "compatDir strictly inside ~/.otx/private-tmux/"
    );
    assert.equal(existsSync(join(localBin, "tmux")), false, "NEVER place tmux in ~/.local/bin");

    // Remove P881 package dirs to simulate package replacement/rollback completion!
    rmSync(pkgGen1, { recursive: true, force: true });
    rmSync(pkgGen2, { recursive: true, force: true });

    // Probe child script using ACTUAL pre-P881 TerminalSessionManager
    const probeScript = join(root, "probe-pre-p881.mjs");
    writeFileSync(
      probeScript,
      `
import { TerminalSessionManager } from ${JSON.stringify(join(pkgPreP881, "host-service", "terminal-session-manager.mjs"))};
const mgr = new TerminalSessionManager({ configDir: ${JSON.stringify(configDir)}, homePath: ${JSON.stringify(homePath)}, shellPath: "/bin/sh" });
const listed = await mgr.listSessions("alice");
const panes = [];
for (const item of listed) {
  const rec = mgr.getSessionRecord(item.terminal_id, "alice");
  const res = await mgr.runTmux(rec, ["display-message", "-p", "-t", rec.target, "#{pane_pid}|#{pane_tty}"]);
  panes.push({ id: item.terminal_id, pane: res.stdout.trim() });
}
// Also verify the wrapper strips compatDir from PATH when executing commands!
const pathCheck = await mgr.runTmux(mgr.getSessionRecord(listed[0].terminal_id, "alice"), ["run-shell", "printf %s \\"$PATH\\""]);
console.log(JSON.stringify({ tmuxCommand: mgr.tmuxCommand, count: listed.length, panes, shellPath: pathCheck.stdout.trim() }));
`
    );

    const strippedUserEnv = { HOME: homePath, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };

    // 10a. Full Host rollback env (OYSTERUN_TMUX_COMMAND + internal compatDir): BOTH generations listed & controllable!
    const rollbackEnv = buildRollbackHostEnv(strippedUserEnv, compat);
    const runViaEnv = spawnSync(process.execPath, [probeScript], { encoding: "utf8", env: rollbackEnv });
    assert.equal(runViaEnv.status, 0, runViaEnv.stderr);
    const parsedA = JSON.parse(runViaEnv.stdout.trim());
    assert.equal(parsedA.count, 2, "pre-P881 manager must list BOTH surviving generations on stripped PATH");
    assert.deepEqual(
      parsedA.panes.map((p) => p.pane).sort(),
      [before1, before2].sort(),
      "exact live shell PIDs and TTYs preserved across rollback"
    );
    assert.equal(parsedA.shellPath.includes(compat.compatDir), false, "wrapper must strip compatDir from spawned shell PATH");

    // 10b. Bare `tmux` invocation (OYSTERUN_TMUX_COMMAND unset, ONLY Host-internal compatDir on child PATH): still lists BOTH!
    const bareTmuxEnv = { ...rollbackEnv };
    delete bareTmuxEnv.OYSTERUN_TMUX_COMMAND;
    const runViaBareTmux = spawnSync(process.execPath, [probeScript], { encoding: "utf8", env: bareTmuxEnv });
    assert.equal(runViaBareTmux.status, 0, runViaBareTmux.stderr);
    const parsedB = JSON.parse(runViaBareTmux.stdout.trim());
    assert.equal(parsedB.tmuxCommand, "tmux");
    assert.equal(parsedB.count, 2, "bare `tmux` inside rolled-back Host still lists BOTH surviving generations");
    assert.equal(parsedB.shellPath.includes(compat.compatDir), false, "compatDir never leaks into spawned shell PATH");

    // 10c. User's own stripped PATH remains completely unmodified (zero tmux on user PATH!)
    const userWhich = spawnSync("/bin/sh", ["-c", "command -v tmux"], { encoding: "utf8", env: strippedUserEnv });
    assert.notEqual(userWhich.status, 0, "user PATH must remain free of private tmux");

    // 10d. Wrapper file AND rollback-compat directory MUST strictly have mode 0700 (fix-r3 #3)
    assert.equal(statSync(compat.compatDir).mode & 0o777, 0o700, "rollback-compat dir must be mode 0700");
    assert.equal(statSync(compat.wrapperPath).mode & 0o777, 0o700, "rollback-compat/tmux wrapper must be mode 0700");
  } finally {
    process.env.PATH = prevPath;
    if (prevOverride !== undefined) process.env.OYSTERUN_TMUX_COMMAND = prevOverride;
    for (const sock of socketsToCleanup) killSocketBestEffort(bundled.binaryPath, sock);
  }
});

// =============================================================================
// 11. Fix-r3 #1: Strict list-panes Row Validation (Malformed Rows Never Kill Live Jobs)
// =============================================================================
test("11. Fix-r3 #1: malformed list-panes rows preserve live jobs, never invoke kill-server, and defer cache pruning", async (t) => {
  // 11a. Pure classifier matrix across all malformed, idle, and busy variants
  const malformedCases = [
    "",
    "\n",
    "sh",
    "0|",
    "|sh",
    "2|bash",
    "-1|bash",
    "1|",
    "0|sh|sleep",
    "0|   ",
    "0|sh\n0|",
    "0|sh\n\n0|bash",
    "0|sleep\n0|",
  ];
  for (const sample of malformedCases) {
    assert.equal(
      classifyPaneListOutput(sample).state,
      "uncertain",
      `expected uncertain for malformed list-panes output: ${JSON.stringify(sample)}`
    );
  }
  assert.equal(classifyPaneListOutput("0|sh\n").state, "idle");
  assert.equal(classifyPaneListOutput("0|-zsh\n1|sleep\n").state, "idle");
  assert.equal(classifyPaneListOutput("0|sleep\n").state, "busy");
  assert.equal(classifyPaneListOutput("0|sh\n0|sleep\n").state, "busy");

  // 11b. Real tmux server confirmation: substitute ONLY list-panes with malformed rows;
  // real kill-server must NEVER be invoked and the live sleep PID must survive every variant!
  const root = makeShortTemp(t, "p881p11-");
  const homePath = join(root, "home");
  const configDir = join(root, "host-a");
  const socketRoot = join(homePath, ".otx");
  for (const d of [homePath, configDir, socketRoot]) mkdirSync(d, { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  let rec = null;
  try {
    const mgr = new TerminalSessionManager({
      packageRoot: REPO_ROOT,
      configDir,
      homePath,
      socketRoot,
      shellPath: "/bin/sh",
      sleepFn: async () => {},
    });
    const tab = await mgr.startSession("alice", root);
    rec = mgr.getSessionRecord(tab.terminal_id, "alice");
    await mgr.runTmux(rec, ["send-keys", "-t", rec.target, "sleep 120", "C-m"]);
    await waitFor("tab busy with sleep", async () => (await mgr.refreshSession(tab.terminal_id, "alice"))?.process_running === true);
    const livePanePid = execFileSync(
      bundled.binaryPath,
      ["-f", "/dev/null", "-S", rec.socketPath, "display-message", "-p", "#{pane_pid}"],
      { encoding: "utf8" }
    ).trim();

    for (const malformedStdout of ["0|", "|sh", "2|bash", "0|sh|sleep", "0|sh\n0|", "0|   ", "-1|sh", "0|sh\n\n0|bash"]) {
      let killServerCalls = 0;
      const res = removeHostTerminals({
        configDir,
        homePath,
        packageRoot: REPO_ROOT,
        preserveBusy: true,
        prunePrivateTmux: true,
        spawn: (cmd, args, opts) => {
          if (args.includes("list-panes")) {
            return { status: 0, stdout: `${malformedStdout}\n`, stderr: "" };
          }
          if (args.includes("kill-server")) {
            killServerCalls += 1;
          }
          return spawnSync(cmd, args, opts);
        },
      });
      assert.equal(killServerCalls, 0, `kill-server must NEVER run for malformed list-panes ${JSON.stringify(malformedStdout)}`);
      assert.equal(res.preserved_busy, 1);
      assert.equal(res.preserved_uncertain, 1);
      assert.equal(res.pruning_deferred, true);
      assert.equal(res.removed, false);
      assert.equal(existsSync(rec.socketPath), true);
      assert.equal(existsSync(mgr.registryPath(rec)), true);
      const stillAlivePid = execFileSync(
        bundled.binaryPath,
        ["-f", "/dev/null", "-S", rec.socketPath, "display-message", "-p", "#{pane_pid}"],
        { encoding: "utf8" }
      ).trim();
      assert.equal(stillAlivePid, livePanePid, `live pane PID must survive malformed row ${JSON.stringify(malformedStdout)}`);
    }
  } finally {
    if (rec) killSocketBestEffort(bundled.binaryPath, rec.socketPath);
  }
});

// =============================================================================
// 12. Fix-r3 #2 & #3: Restored Service Definition (macOS LaunchAgent plist &
//     Linux systemd unit) Rollback Handoff Under Stripped PATH + Mode 0700
// =============================================================================
test("12. Fix-r3 #2 & #3: restored plist and Linux systemd unit deliver OYSTERUN_TMUX_COMMAND to pre-P881 Host on stripped PATH without polluting user PATH", async (t) => {
  const root = makeShortTemp(t, "p881sd-");
  const homePath = join(root, "home");
  const configDir = join(root, "host-a");
  const socketRoot = join(homePath, ".otx");
  const localBin = join(homePath, ".local", "bin");
  for (const d of [homePath, configDir, socketRoot, localBin]) mkdirSync(d, { recursive: true });

  const bundled = resolveBundledPrivateTmux({ packageRoot: REPO_ROOT });
  const socketsToCleanup = [];
  const prevPath = process.env.PATH;
  const prevOverride = process.env.OYSTERUN_TMUX_COMMAND;

  try {
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    delete process.env.OYSTERUN_TMUX_COMMAND;

    const pkgGen1 = join(root, "pkg-gen1");
    const pkgGen2 = join(root, "pkg-gen2");
    const pkgPreP881 = join(root, "pkg-pre-p881");
    for (const pkg of [pkgGen1, pkgGen2]) {
      cpSync(join(REPO_ROOT, "host-service", "assets", "private-tmux"), join(pkg, "host-service", "assets", "private-tmux"), { recursive: true });
    }
    const gen2ManifestPath = join(pkgGen2, "host-service", "assets", "private-tmux", "manifest.json");
    const gen2Manifest = JSON.parse(readFileSync(gen2ManifestPath, "utf8"));
    gen2Manifest.tmux_version = "3.8b-sd2";
    writeFileSync(gen2ManifestPath, `${JSON.stringify(gen2Manifest, null, 2)}\n`);

    mkdirSync(join(pkgPreP881, "host-service"), { recursive: true });
    const preP881Base = "ccd5c6fa3f387a176b678abb16e59233dccfd276";
    for (const file of ["terminal-session-manager.mjs", "terminal-bash-init.sh"]) {
      writeFileSync(
        join(pkgPreP881, "host-service", file),
        execFileSync("/usr/bin/git", ["-C", REPO_ROOT, "show", `${preP881Base}:host-service/${file}`])
      );
    }

    const mgrGen1 = new TerminalSessionManager({ packageRoot: pkgGen1, configDir, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
    const tab1 = await mgrGen1.startSession("alice", root);
    const rec1 = mgrGen1.getSessionRecord(tab1.terminal_id, "alice");
    socketsToCleanup.push(rec1.socketPath);
    await mgrGen1.runTmux(rec1, ["send-keys", "-t", rec1.target, "sleep 120", "C-m"]);

    const mgrGen2 = new TerminalSessionManager({ packageRoot: pkgGen2, configDir, homePath, socketRoot, shellPath: "/bin/sh", sleepFn: async () => {} });
    const tab2 = await mgrGen2.startSession("alice", root, { createNew: true });
    const rec2 = mgrGen2.getSessionRecord(tab2.terminal_id, "alice");
    socketsToCleanup.push(rec2.socketPath);
    await mgrGen2.runTmux(rec2, ["send-keys", "-t", rec2.target, "sleep 120", "C-m"]);
    await waitFor("both gens busy", async () => {
      const a = await mgrGen2.refreshSession(tab1.terminal_id, "alice");
      const b = await mgrGen2.refreshSession(tab2.terminal_id, "alice");
      return a?.process_running === true && b?.process_running === true;
    });

    const queryPane = async (rec) =>
      (await mgrGen2.runTmux(rec, ["display-message", "-p", "-t", rec.target, "#{pid}|#{pane_pid}|#{pane_tty}"])).stdout.trim();
    const before1 = await queryPane(rec1);
    const before2 = await queryPane(rec2);

    const compat = preparePreP881RollbackTmuxCompat({
      currentPackageRoot: pkgGen2,
      restoredPackageRoot: pkgPreP881,
      sharedSocketRoot: socketRoot,
      configDir,
    });
    assert.equal(compat.needed, true);
    assert.equal(statSync(compat.compatDir).mode & 0o777, 0o700, "compatDir mode 0700");
    assert.equal(statSync(compat.wrapperPath).mode & 0o777, 0o700, "wrapper mode 0700");

    // Remove P881 packages to emulate completed rollback swap
    rmSync(pkgGen1, { recursive: true, force: true });
    rmSync(pkgGen2, { recursive: true, force: true });

    // 12a. macOS LaunchAgent plist snapshot -> rollback restore with compat overrides
    const plistBundle = {
      schema_version: 1,
      artifact: {
        package_root: "/opt/task/prefix/lib/node_modules/oysterun",
        package_realpath: "/opt/task/prefix/lib/node_modules/oysterun",
        package_version: "1.5.7",
        integrity_sha256: "b".repeat(64),
      },
      host: {
        launch_domain: "gui/501",
        user: "fixture-user",
        stack_name: "test_p881",
        port: 49881,
        config_dir: configDir,
        stack_root: join(root, "stacks", "test_p881"),
        log_dir: join(root, "stacks", "test_p881", "logs"),
        host_log: join(root, "stacks", "test_p881", "logs", "host.log"),
        service_label: "com.oysterun.host.test-p881",
        stack_kind: "custom",
        production: false,
      },
      runtime: {
        node_path: "/opt/task/node/bin/node",
        node_realpath: "/opt/task/node/bin/node-real",
        node_version: "v22.19.0",
        node_abi: "127",
        npm_cli_path: "/opt/task/node/lib/node_modules/npm/bin/npm-cli.js",
        npm_cli_realpath: "/opt/task/node/lib/node_modules/npm/bin/npm-cli-real.js",
        npm_version: "10.9.3",
        platform: "darwin",
        architecture: "arm64",
        toolchain_identity_digest: "a".repeat(64),
      },
      update: {
        registry_authority: "task_registry",
        registry_url: "http://127.0.0.1:49882",
        state_path: join(configDir, "update-registry.json"),
      },
      provider_resolution: { path_entries: ["/opt/task/node/bin", "/usr/bin", "/bin"], environment: {} },
      version_owned: { environment: {}, top_level: {}, run_at_load: true, keep_alive: true, throttle_interval: 12 },
    };
    const definitionPath = join(root, "com.oysterun.host.test-p881.plist");
    const rendered = renderServiceDefinition(plistBundle);
    writeFileSync(definitionPath, rendered.bytes);
    const snapshot = snapshotServiceDefinition({ definitionPath, snapshotPath: join(root, "snapshot.json") });

    // Non-allowlisted override key (PATH) MUST be rejected fail-closed
    assert.throws(
      () => restoreServiceDefinitionSnapshot({ definitionPath, snapshot, rendered, environmentOverrides: { PATH: "/bad" } }),
      /not permitted/
    );

    const restored = restoreServiceDefinitionSnapshot({
      definitionPath,
      snapshot,
      rendered,
      environmentOverrides: compat.envPatch,
    });
    assert.equal(restored.state, "source");
    assert.equal(restored.compat_environment_applied, true);
    assert.ok(restored.applied_environment_keys.includes("OYSTERUN_TMUX_COMMAND"));
    // Idempotent retry on already-restored compat plist must succeed
    const restoredAgain = restoreServiceDefinitionSnapshot({
      definitionPath,
      snapshot,
      rendered,
      environmentOverrides: compat.envPatch,
    });
    assert.equal(restoredAgain.restored_sha256, restored.restored_sha256);

    const probeScript = join(root, "probe-restored-host.mjs");
    writeFileSync(
      probeScript,
      `
import { TerminalSessionManager } from ${JSON.stringify(join(pkgPreP881, "host-service", "terminal-session-manager.mjs"))};
const mgr = new TerminalSessionManager({ configDir: ${JSON.stringify(configDir)}, homePath: ${JSON.stringify(homePath)}, shellPath: "/bin/sh" });
const listed = await mgr.listSessions("alice");
const panes = [];
for (const item of listed) {
  const rec = mgr.getSessionRecord(item.terminal_id, "alice");
  panes.push((await mgr.runTmux(rec, ["display-message", "-p", "-t", rec.target, "#{pid}|#{pane_pid}|#{pane_tty}"])).stdout.trim());
  await mgr.runTmux(rec, ["set-option", "-t", rec.sessionName, "@p881_restored", "ok"]);
}
const shellPath = (await mgr.runTmux(mgr.getSessionRecord(listed[0].terminal_id, "alice"), ["run-shell", "printf %s \\"$PATH\\""])).stdout.trim();
console.log(JSON.stringify({ tmuxCommand: mgr.tmuxCommand, count: listed.length, panes, shellPath }));
`
    );

    const strippedPath = "/usr/bin:/bin:/usr/sbin:/sbin";
    if (process.platform === "darwin") {
      execFileSync("/usr/bin/plutil", ["-lint", definitionPath]);
      const parsedPlist = JSON.parse(
        execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", definitionPath], { encoding: "utf8" })
      );
      const plistEnv = parsedPlist.EnvironmentVariables;
      assert.equal(plistEnv.OYSTERUN_TMUX_COMMAND, compat.wrapperPath, "restored plist carries OYSTERUN_TMUX_COMMAND");
      assert.equal(String(plistEnv.PATH).includes(compat.compatDir), false, "restored plist PATH never exposes compatDir");

      // Emulate clean macOS machine with NO external tmux on PATH using ONLY parsed plist env + stripped PATH
      const cleanMacLaunchEnv = { ...plistEnv, HOME: homePath, PATH: strippedPath };
      const macRun = spawnSync(process.execPath, [probeScript], { encoding: "utf8", env: cleanMacLaunchEnv });
      assert.equal(macRun.status, 0, macRun.stderr);
      const macOut = JSON.parse(macRun.stdout.trim());
      assert.equal(macOut.tmuxCommand, compat.wrapperPath);
      assert.equal(macOut.count, 2, "actual pre-P881 manager under parsed plist env + stripped PATH lists 2/2 generations");
      assert.deepEqual(macOut.panes.sort(), [before1, before2].sort());
      assert.equal(macOut.shellPath.includes(compat.compatDir), false, "spawned shell PATH stays clean");
      assert.equal(existsSync(join(localBin, "tmux")), false, "zero ~/.local/bin/tmux link");
    }

    // 12b. Linux systemd user boot unit rollback handoff (parsed Environment= lines under stripped PATH)
    const unitPaths = bootAutostartPaths({ homeDir: homePath });
    mkdirSync(unitPaths.unitDir, { recursive: true });
    writeFileSync(
      unitPaths.unitPath,
      renderBootUnit({
        nodeBin: "/opt/task/node/bin/node",
        packageRoot: pkgPreP881,
        configDir,
        homeDir: homePath,
      }),
      { mode: 0o600 }
    );
    let daemonReloads = 0;
    const unitRes = applyRollbackEnvironmentOverridesToBootUnit({
      homeDir: homePath,
      environmentOverrides: compat.envPatch,
      run: () => {
        daemonReloads += 1;
        return { status: 0, stdout: "", stderr: "" };
      },
    });
    assert.equal(unitRes.applied, true);
    assert.equal(unitRes.changed, true);
    assert.equal(daemonReloads, 1);
    assert.equal(statSync(unitPaths.unitPath).mode & 0o777, 0o600);

    const unitText = readFileSync(unitPaths.unitPath, "utf8");
    const systemdEnv = {};
    for (const line of unitText.split("\n")) {
      const m = line.match(/^Environment="([^=]+)=(.*)"$/);
      if (m) systemdEnv[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/%%/g, "%");
    }
    assert.equal(systemdEnv.OYSTERUN_TMUX_COMMAND, compat.wrapperPath, "systemd unit carries OYSTERUN_TMUX_COMMAND");
    assert.equal(String(systemdEnv.PATH).includes(compat.compatDir), false, "systemd unit PATH never exposes compatDir");

    // Emulate clean Linux machine with NO external tmux on PATH using parsed systemd Environment= + stripped PATH
    const linuxRun = spawnSync(process.execPath, [probeScript], {
      encoding: "utf8",
      env: { ...systemdEnv, HOME: homePath, PATH: strippedPath },
    });
    assert.equal(linuxRun.status, 0, linuxRun.stderr);
    const linuxOut = JSON.parse(linuxRun.stdout.trim());
    assert.equal(linuxOut.tmuxCommand, compat.wrapperPath);
    assert.equal(linuxOut.count, 2, "actual pre-P881 manager under parsed systemd unit env + stripped PATH lists 2/2 generations");
    assert.deepEqual(linuxOut.panes.sort(), [before1, before2].sort());

    // Foreign systemd unit MUST be left completely untouched
    const foreignHome = join(root, "foreign-home");
    const foreignPaths = bootAutostartPaths({ homeDir: foreignHome });
    mkdirSync(foreignPaths.unitDir, { recursive: true });
    writeFileSync(foreignPaths.unitPath, "[Unit]\nDescription=User Custom\n");
    const foreignRes = applyRollbackEnvironmentOverridesToBootUnit({
      homeDir: foreignHome,
      environmentOverrides: compat.envPatch,
      run: () => ({ status: 0 }),
    });
    assert.equal(foreignRes.applied, false);
    assert.equal(foreignRes.reason, "foreign");
    assert.equal(readFileSync(foreignPaths.unitPath, "utf8"), "[Unit]\nDescription=User Custom\n");
  } finally {
    process.env.PATH = prevPath;
    if (prevOverride !== undefined) process.env.OYSTERUN_TMUX_COMMAND = prevOverride;
    for (const sock of socketsToCleanup) killSocketBestEffort(bundled.binaryPath, sock);
  }
});
