// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  TerminalSessionManager,
  buildTerminalSeed,
  clampTerminalSize,
  decodeControlModeOutput,
  encodeSendKeysCommands,
} from "./terminal-session-manager.mjs";

// P415: the Host terminal stream. Pure control-mode helpers first, then the manager
// against a real tmux on a private socket (two devices, size owner, seed, input, exit),
// then the web-chat link-rule and input tests.
const repoRoot = resolve(import.meta.dirname, "..");
const webRoot = resolve(repoRoot, "dev/client/web-chat");
let checks = 0;
const check = async (name, fn) => {
  await fn();
  checks += 1;
  console.log(`ok - ${name}`);
};

await check("control-mode output decoding keeps raw bytes, UTF-8 and OSC 8", () => {
  assert.deepEqual(
    decodeControlModeOutput("a\\015\\012\\033]8;;https://x.example\\033\\134b\\134"),
    Buffer.from("a\r\n\x1b]8;;https://x.example\x1b\\b\\", "latin1")
  );
  const utf8 = Buffer.from("你好", "utf8").toString("latin1");
  assert.equal(decodeControlModeOutput(utf8).toString("utf8"), "你好");
});

await check("input bytes become chunked send-keys -H commands", () => {
  assert.deepEqual(encodeSendKeysCommands("t:0.0", "\x1b[A你"), [
    "send-keys -t t:0.0 -H 1b 5b 41 e4 bd a0",
  ]);
  const big = encodeSendKeysCommands("t:0.0", Buffer.alloc(600, 0x61));
  assert.equal(big.length, 3);
  assert.equal(big.join(" ").split(" 61").length - 1, 600);
});

await check("sizes are clamped to sane bounds", () => {
  assert.deepEqual(clampTerminalSize(1, 1), { cols: 10, rows: 3 });
  assert.deepEqual(clampTerminalSize(9999, 9999), { cols: 500, rows: 300 });
  assert.deepEqual(clampTerminalSize(NaN, undefined), { cols: 80, rows: 24 });
});

await check("seed restores alternate screen, scroll region, cursor keys and cursor", () => {
  const seed = buildTerminalSeed({
    state: {
      alternate: true,
      cursorX: 4,
      cursorY: 2,
      cursorVisible: false,
      applicationCursorKeys: true,
      scrollUpper: 1,
      scrollLower: 20,
      paneHeight: 24,
    },
    normalLines: ["$ vim"],
    alternateLines: ["~", "~"],
  });
  assert.equal(seed, "$ vim\x1b[0m\x1b[?1049h\x1b[H\x1b[2J~\r\n~\x1b[0m\x1b[2;21r\x1b[?1h\x1b[3;5H\x1b[?25l");
});

const tmux = spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim();
assert(tmux, "tmux is required on PATH for the P415 stream test");
const scratch = mkdtempSync(join(tmpdir(), "p415-terminal-"));
// Unix socket paths are limited to 104 bytes; the isolated TMPDIR is longer.
const socketRoot = mkdtempSync("/tmp/p415-");
const manager = new TerminalSessionManager({
  tmuxCommand: tmux,
  shellPath: "/bin/sh",
  socketRoot,
  reseedDelayMs: 50,
});

function device(name) {
  const record = { name, output: Buffer.alloc(0), messages: [], closed: null };
  record.sink = {
    output: (data) => {
      record.output = Buffer.concat([record.output, data]);
    },
    message: (payload) => record.messages.push(payload),
    closed: (reason) => {
      record.closed = reason;
    },
  };
  record.text = () => record.output.toString("utf8");
  record.last = (type) => record.messages.filter((m) => m.type === type).at(-1);
  return record;
}
async function waitFor(what, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
}

try {
  const started = await manager.startSession("dashboard-admin", scratch);
  const id = started.terminal_id;

  const desktop = device("desktop");
  const desktopClient = await manager.attachClient(id, "dashboard-admin", { cols: 120, rows: 30, sink: desktop.sink });

  await waitFor("interactive shell", () => {
    const session = manager.sessions.get(id);
    if (!session) return false;
    const current = spawnSync(tmux, ["-S", session.socketPath, "display", "-p", "-t", session.target, "#{pane_current_command}"], { encoding: "utf8" });
    return current.status === 0 && /(?:^|\/)(?:ba|z|da|k)?sh$/.test(current.stdout.trim());
  }, 15000);

  await check("opening a device seeds the screen and makes it the size owner", () => {
    assert.equal(desktop.messages[0].type, "state");
    assert.equal(desktop.messages[0].terminal.state, "running");
    assert.deepEqual(desktop.last("size"), { type: "size", cols: 120, rows: 30, owner: true });
    assert.equal(typeof desktop.last("seed").data, "string");
  });

  await check("typed bytes reach the shell and its output streams back with FORCE_HYPERLINK", async () => {
    const command = Buffer.from("echo p415-$FORCE_HYPERLINK\r", "utf8");
    const deadline = Date.now() + 15000;
    while (!desktop.text().includes("p415-1") && Date.now() < deadline) {
      await desktopClient.input(command);
      await waitFor("echo output or retry interval", () => desktop.text().includes("p415-1") || Date.now() + 500 >= deadline,
        Math.min(500, Math.max(25, deadline - Date.now()))).catch(() => {});
    }
    assert.ok(desktop.text().includes("p415-1"), "the streamed terminal output contains the marker and FORCE_HYPERLINK value");
  });

  await check("tmux window follows the owner's size", async () => {
    const size = spawnSync(tmux, ["-S", started && manager.sessions.get(id).socketPath, "display", "-p", "-t", manager.sessions.get(id).target, "#{window_width}x#{window_height}"], { encoding: "utf8" }).stdout.trim();
    assert.equal(size, "120x30");
  });

  const phone = device("phone");
  const phoneClient = await manager.attachClient(id, "dashboard-admin", { cols: 45, rows: 12, sink: phone.sink });

  await check("the device that opened last owns the size; the other is told and re-seeded", async () => {
    assert.deepEqual(phone.last("size"), { type: "size", cols: 45, rows: 12, owner: true });
    assert.deepEqual(desktop.last("size"), { type: "size", cols: 45, rows: 12, owner: false });
    await waitFor("desktop re-seed", () => desktop.messages.filter((m) => m.type === "seed").length >= 2);
    assert(phone.last("seed").data.includes("p415-1"), "the new device sees the earlier output");
  });

  await check("typing on the other device takes the size back (and repeats)", async () => {
    for (const [typer, other, cols] of [[desktopClient, phone, 120], [phoneClient, desktop, 45], [desktopClient, phone, 120]]) {
      const seeds = other.messages.filter((m) => m.type === "seed").length;
      await typer.input(Buffer.from(":\r"));
      assert.equal(other.last("size").owner, false);
      assert.equal(other.last("size").cols, cols);
      await waitFor("follower re-seed", () => other.messages.filter((m) => m.type === "seed").length > seeds);
    }
    assert.equal(desktop.last("size").owner, true);
  });

  await check("input that switches the size owner keeps its order (text before the Enter that follows)", async () => {
    const marker = `order-${Date.now()}`;
    void phoneClient.input(Buffer.from(`echo ${marker}`));
    await phoneClient.input(Buffer.from("\r"));
    await waitFor("ordered echo output", () => phone.text().includes(`\n${marker}`) || phone.text().includes(`\r\n${marker}\r\n`));
    void desktopClient.input(Buffer.from(`echo ${marker}-back`));
    await desktopClient.input(Buffer.from("\r"));
    await waitFor("ordered echo output back", () => desktop.text().includes(`${marker}-back\r\n`));
  });

  await check("an automatic reconnect rejoins as a follower and does not change the size", async () => {
    const before = { ...manager.sessions.get(id).size };
    const back = device("reconnect");
    const backClient = await manager.attachClient(id, "dashboard-admin", { cols: 30, rows: 8, sink: back.sink, claimSize: false });
    assert.deepEqual(manager.sessions.get(id).size, before);
    assert.deepEqual(back.last("size"), { type: "size", cols: before.cols, rows: before.rows, owner: false });
    assert(back.last("seed"), "the reconnect is still redrawn");
    backClient.close("device disconnected");
  });

  await check("a follower's own resize does not change the shared size; the owner's does", async () => {
    await phoneClient.resize(50, 14);
    assert.equal(manager.sessions.get(id).size.cols, 120);
    await desktopClient.resize(100, 28);
    assert.deepEqual(phone.last("size"), { type: "size", cols: 100, rows: 28, owner: false });
  });

  await check("reconnecting restores scrollback in the seed", async () => {
    await desktopClient.input(Buffer.from("i=0; while [ $i -lt 80 ]; do echo line-$i; i=$((i+1)); done\r"));
    await waitFor("80 lines", () => desktop.text().includes("line-79"));
    phoneClient.close("device disconnected");
    const again = device("phone-again");
    const againClient = await manager.attachClient(id, "dashboard-admin", { cols: 45, rows: 12, sink: again.sink });
    const seed = again.last("seed").data;
    assert(seed.includes("line-0") && seed.includes("line-79"), "seed includes scrollback");
    againClient.close("device disconnected");
  });

  await check("a full-screen program is restored with alternate screen and cursor-key mode", async () => {
    await desktopClient.input(Buffer.from("printf '\\033[?1049h\\033[?1hFULLSCREEN'; sleep 30\r"));
    await waitFor("alt screen", () => desktop.text().includes("FULLSCREEN"));
    const viewer = device("viewer");
    const viewerClient = await manager.attachClient(id, "dashboard-admin", { cols: 100, rows: 28, sink: viewer.sink });
    const seed = viewer.last("seed").data;
    assert(seed.includes("\x1b[?1049h") && seed.includes("\x1b[?1h") && seed.includes("FULLSCREEN"));
    viewerClient.close("device disconnected");
    await desktopClient.input(Buffer.from("\x03printf '\\033[?1l\\033[?1049l'\r"));
  });

  await check("another owner's terminal is refused", async () => {
    await assert.rejects(
      manager.attachClient(id, "someone-else", { cols: 80, rows: 24, sink: device("x").sink }),
      /does not belong/
    );
  });

  await check("the shell exiting closes the tab for every device", async () => {
    await desktopClient.input(Buffer.from("exit 3\r"));
    await waitFor("closed state", () => desktop.last("state")?.terminal.state === "closed", 8000);
    assert.equal(desktop.last("state").terminal.exit_code, 3);
    const before = desktop.output.length;
    await desktopClient.input(Buffer.from("echo ignored\r"));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(desktop.output.length, before, "input to an exited terminal is not sent");
  });

  await check("Restart replaces the shell; Close ends the streams", async () => {
    const restarted = await manager.startSession("dashboard-admin", scratch, { restart: true });
    assert.notEqual(restarted.terminal_id, id);
    assert.equal(desktop.closed, "terminal closed");
    const watcher = device("watcher");
    await manager.attachClient(restarted.terminal_id, "dashboard-admin", { cols: 80, rows: 24, sink: watcher.sink });
    const closed = await manager.closeSession(restarted.terminal_id, "dashboard-admin");
    assert.equal(closed.state, "closed");
    assert.equal(watcher.last("state").terminal.state, "closed");
    assert.equal(watcher.closed, "terminal closed");
    await assert.rejects(
      manager.attachClient(restarted.terminal_id, "dashboard-admin", { cols: 80, rows: 24, sink: device("late").sink }),
      /not running/
    );
  });
} finally {
  for (const session of manager.sessions.values()) {
    spawnSync(tmux, ["-S", session.socketPath, "kill-server"]);
  }
  rmSync(scratch, { recursive: true, force: true });
  rmSync(socketRoot, { recursive: true, force: true });
}

await check("Host source has no polled pane text, key/text routes or Host URL extraction", () => {
  const server = readFileSync(resolve(repoRoot, "host-service/server.mjs"), "utf8");
  const managerSource = readFileSync(resolve(repoRoot, "host-service/terminal-session-manager.mjs"), "utf8");
  for (const removed of ['"/terminal/session"', '"/terminal/input"', '"/terminal/key"']) {
    assert(!server.includes(removed), `${removed} must be removed`);
  }
  assert(server.includes('url.pathname === "/terminal/stream"'));
  for (const removed of ["extractWrappedUrls", "pane_text", "extracted_links", "capture-pane\", \"-p\", \"-J\", \"-t\", session.target, \"-S\""]) {
    assert(!managerSource.includes(removed), `${removed} must be removed`);
  }
  const auth = readFileSync(resolve(repoRoot, "dev/client/web-chat/src/oysterun/OysterunHostAuthBoundary.tsx"), "utf8");
  const router = readFileSync(resolve(repoRoot, "dev/client/web-chat/src/app/pages/Router.tsx"), "utf8");
  assert.match(router, /path="\/app\/terminal"[\s\S]*?<TerminalSurface \/>/);
  // Strict navigation inventory (aligned with test-p270-auth-recovery.mjs): ONLY the P827 Cloud account-login
  // redirect and the narrowly scoped P849/Case-1 Managed Web revocation exit to trusted Cloud My Hosts.
  // Terminal, password-login, return, local/direct, and regular expiry paths NEVER reload or redirect off-origin.
  assert.doesNotMatch(auth, /window\.location\.reload\s*\(/);
  assert.deepEqual(
    auth.match(/window\.location\.(?:assign|replace)\([^)]*\)/g) || [],
    [
      "window.location.replace(targetUrl)",
      "window.location.assign(payload.login_url)",
    ]
  );
  const revocationRedirectMatch = auth.match(
    /function redirectManagedWebToTrustedMyHostsAfterRevocation\([^)]*\): boolean \{[\s\S]*?\n\}/
  );
  assert.ok(
    revocationRedirectMatch,
    "redirectManagedWebToTrustedMyHostsAfterRevocation helper must exist"
  );
  assert.match(revocationRedirectMatch[0], /if \(isOysterunCapacitorAppRuntime\(\)\) return false;/);
  assert.match(revocationRedirectMatch[0], /const targetUrl = resolveTrustedWebMyHostsExitUrl\(\{ code \}\);/);
  assert.match(revocationRedirectMatch[0], /if \(!targetUrl\) return false;/);
  assert.match(revocationRedirectMatch[0], /window\.location\.replace\(targetUrl\);/);
  assert.equal(
    (auth.match(/redirectManagedWebToTrustedMyHostsAfterRevocation\(/g) || []).length,
    4,
    "redirectManagedWebToTrustedMyHostsAfterRevocation must only be defined once and called from the three remote_revoked paths"
  );
  assert.match(
    auth,
    /if \(reason === 'remote_revoked'\) \{[\s\S]*?if \(redirectManagedWebToTrustedMyHostsAfterRevocation\(code\)\) \{/
  );
  assert.match(
    auth,
    /result\.status === 'remote_revoked'\s*&&\s*redirectManagedWebToTrustedMyHostsAfterRevocation\(result\.code\)/
  );
  assert.match(
    auth,
    /isRemoteRevoked\s*&&\s*redirectManagedWebToTrustedMyHostsAfterRevocation\(decision\.code\)/
  );
  const surface = readFileSync(resolve(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.tsx"), "utf8");
  assert(!surface.includes("searchParams.get('token')"), "the Terminal page does not consume a URL token");
  assert(!surface.includes("searchParams.set('token')"), "the Terminal stream URL stays credential-free");
  assert.match(surface, /subscribeOysterunSessionCollectionChange/, "terminal collection changes use the existing Host feed");
  assert.doesNotMatch(surface, /setInterval\(sync/, "terminal pages do not poll the Host collection");
  // xterm.js's fit add-on measures the screen element's full box: the inset must not be on it.
  const css = readFileSync(resolve(repoRoot, "dev/client/web-chat/src/oysterun/surfaces/terminal/TerminalSurface.css"), "utf8");
  const screenRule = css.slice(css.indexOf(".oysterun-terminal-surface .terminal-screen {"), css.indexOf("}", css.indexOf(".oysterun-terminal-surface .terminal-screen {")));
  assert(screenRule.includes("padding: 0"), "terminal screen has no padding");
  assert(!/\.terminal-screen\s*\{[^}]*padding:\s*[1-9]/.test(css), "no rule pads the terminal screen");
  assert(!surface.includes("terminal-links") && !surface.includes("Detected Links"));
});

for (const script of ["scripts/test-p415-terminal-links.ts", "scripts/test-p415-terminal-input.ts"]) {
  await check(`web ${script}`, () => {
    const result = spawnSync(resolve(webRoot, "node_modules/.bin/vite-node"), [script], {
      cwd: webRoot,
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${script}\n${result.stdout}\n${result.stderr}`);
  });
}

console.log(`P415 Host terminal stream: ${checks} checks pass`);
