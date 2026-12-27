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
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PRIVATE_TMUX_ORIGIN,
  classifyTmuxError,
  ensureRetainedPrivateTmux,
  isTmuxControlFailure,
  isTmuxServerConfirmedGone,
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
import { removeHostTerminals } from "./host-terminal-cleanup.mjs";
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
test("6. uninstall_oysterun_launch_agents.sh uses bundled --package-root and never resolves PATH tmux", () => {
  const script = readFileSync(join(REPO_ROOT, "tool_scripts", "uninstall_oysterun_launch_agents.sh"), "utf8");
  assert.doesNotMatch(script, /resolve_command_path\s+tmux/, "uninstall script must never search PATH for tmux");
  assert.match(script, /--package-root\s+"\$\{ROOT_DIR\}"/, "uninstall script must pass --package-root");
  assert.match(script, /--prune-private-tmux/, "uninstall script must prune unused private tmux cache copies");

  const macBuild = readFileSync(join(REPO_ROOT, "tool_scripts", "build_macos_desktop_app.sh"), "utf8");
  assert.match(macBuild, /BUNDLED_TMUX_BIN=/);
  assert.match(macBuild, /otool -L "\$\{BUNDLED_TMUX_BIN\}"/);
  assert.match(macBuild, /\$\{RUNTIME_DIR\}\/bin\/tmux/, "must forbid placing tmux in runtime/bin/");
});
