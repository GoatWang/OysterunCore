// P870 (CP-07, CP-08, CP-09): Unified Web Notification Pipeline, Separate Web
// Locks & Foreground Priority, Cross-Browser Audio Player, Cross-Tab Watched
// Mail/Session Suppression, and Real Host WS Reconnect Cursor Reliability.
// P452: production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(hostServiceDir, "..");
const load = (rel) => import(pathToFileURL(join(repoRoot, rel)).href);

const coordination = await load("dev/client/notifications/web-notification-coordination.mjs");
const capability = await load("dev/client/notifications/browser-notification-capability.mjs");
const feedMod = await load("dev/client/web/src/host-notification-feed.mjs");
const { hashDashboardPassword } = await import("./dashboard-password.mjs");

const {
  WEB_NOTIFICATION_BANNER_LOCK_NAME,
  WEB_NOTIFICATION_SOUND_LOCK_NAME,
  createWebNotificationAudioPlayer,
  createWebNotificationCoordinator,
  decideWebNotificationPresentation,
  playWebNotificationSound,
  selectWebNotificationSoundSources,
  webNotificationClaimId,
  webNotificationClaimLockName,
} = coordination;
const {
  readBrowserNotificationSoundStatus,
  recordBrowserNotificationSoundStatus,
  resolveBrowserNotificationCapability,
} = capability;
const { createHostNotificationFeedController } = feedMod;

function createStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function createClaimStore() {
  const map = new Map();
  const live = (record, now, ttl) => Boolean(record) && now - record.at < ttl;
  return {
    async has(key, now, ttl) {
      return live(map.get(key), now, ttl);
    },
    async put(key, record) {
      map.set(key, record);
    },
    async remove(key) {
      map.delete(key);
    },
    async insertIfAbsent(key, record, now, ttl) {
      if (live(map.get(key), now, ttl)) return false;
      map.set(key, record);
      return true;
    },
    async prune(now, ttl) {
      for (const [key, record] of map) if (!live(record, now, ttl)) map.delete(key);
    },
    size: () => map.size,
  };
}

function createPerNameLocks() {
  const tails = new Map();
  const requested = [];
  return {
    requested,
    request(name, operation) {
      requested.push(name);
      const prev = tails.get(name) ?? Promise.resolve();
      const run = prev.then(() => operation());
      tails.set(name, run.catch(() => undefined));
      return run;
    },
  };
}

test("T1 (CP-08): separate banner & sound Web Locks prevent sound timeout from blocking banner, and timeout pauses + suppresses late play()", async () => {
  assert.equal(webNotificationClaimLockName("banner"), WEB_NOTIFICATION_BANNER_LOCK_NAME);
  assert.equal(webNotificationClaimLockName("sound"), WEB_NOTIFICATION_SOUND_LOCK_NAME);
  assert.notEqual(WEB_NOTIFICATION_BANNER_LOCK_NAME, WEB_NOTIFICATION_SOUND_LOCK_NAME);
  assert.equal(webNotificationClaimId("test", "t-1"), "test:t-1");

  const storage = createStorage();
  const locks = createPerNameLocks();
  const claimStore = createClaimStore();
  const tab = createWebNotificationCoordinator({
    storage,
    locks,
    claimStore,
    tabId: "fg",
    getSoundPriority: () => 0,
  });

  const events = [];
  let resolveLatePlay;
  let pauseCount = 0;
  let currentTimeResets = 0;
  let clearedTimers = 0;
  const statuses = [];
  const hangingAudio = {
    play: () =>
      new Promise((resolve) => {
        resolveLatePlay = resolve;
      }),
    pause: () => {
      pauseCount += 1;
    },
    set currentTime(v) {
      if (v === 0) currentTimeResets += 1;
    },
  };

  const soundPromise = tab.claim("sound", "reply:$lock-split", () =>
    playWebNotificationSound(hangingAudio, {
      timeoutMs: 35,
      onStatus: (s) => statuses.push(s),
      clearTimeoutImpl: (id) => {
        clearedTimers += 1;
        clearTimeout(id);
      },
    }).then((ok) => {
      events.push(`sound:${ok}`);
      return ok;
    })
  );

  // Immediately claim banner while sound is stuck waiting for its 35ms timeout!
  const bannerPromise = tab.claim("banner", "reply:$lock-split", async () => {
    events.push("banner:shown");
    return true;
  });

  const bannerWon = await bannerPromise;
  assert.equal(bannerWon, true);
  assert.deepEqual(events, ["banner:shown"], "banner must complete BEFORE slow/timed-out sound");

  const soundWon = await soundPromise;
  assert.equal(soundWon, false);
  assert.deepEqual(statuses, ["timeout"]);
  assert.equal(pauseCount, 1, "timeout must call pause() immediately");
  assert.ok(currentTimeResets >= 2, "initial seek + timeout reset");

  // Simulate late-resolving play() after timeout handoff -> must immediately pause again, zero late status!
  resolveLatePlay();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pauseCount, 2, "late-resolving play() after timeout must be paused immediately (zero double-play)");
  assert.deepEqual(statuses, ["timeout"], "late play() must NOT overwrite timeout status with played");

  // Fast successful play clears its timeout cleanly.
  const okStatuses = [];
  const fastOk = await playWebNotificationSound(
    { play: () => Promise.resolve() },
    {
      timeoutMs: 500,
      onStatus: (s) => okStatuses.push(s),
      clearTimeoutImpl: (id) => {
        clearedTimers += 1;
        clearTimeout(id);
      },
    }
  );
  assert.equal(fastOk, true);
  assert.deepEqual(okStatuses, ["played"]);
  assert.ok(clearedTimers >= 1, "clearTimeout must be called when play() settles");
});

test("T2 (CP-08): foreground unlocked tab wins sound over background tab; blocked foreground falls back cleanly; HTTP no-Web-Locks degrades cleanly", async () => {
  const storage = createStorage();
  const locks = createPerNameLocks();
  const claimStore = createClaimStore();
  const bgDoc = { visibilityState: "hidden", hasFocus: () => false };
  const fgDoc = { visibilityState: "visible", hasFocus: () => true };

  const bgTab = createWebNotificationCoordinator({
    storage,
    locks,
    claimStore,
    tabId: "bg",
    documentObject: bgDoc,
    isAudioUnlocked: () => false,
    backgroundSoundYieldMs: 40,
  });
  const fgTab = createWebNotificationCoordinator({
    storage,
    locks,
    claimStore,
    tabId: "fg",
    documentObject: fgDoc,
    isAudioUnlocked: () => true,
    backgroundSoundYieldMs: 40,
  });

  // Even when bgTab initiates claim() FIRST, fgTab (unlocked + focused) wins sound!
  const winners = [];
  const [bgRes, fgRes] = await Promise.all([
    bgTab.claim("sound", "reply:$prio-1", async () => {
      winners.push("bg");
      return true;
    }),
    fgTab.claim("sound", "reply:$prio-1", async () => {
      winners.push("fg");
      return true;
    }),
  ]);
  assert.equal(fgRes, true);
  assert.equal(bgRes, false);
  assert.deepEqual(winners, ["fg"], "foreground unlocked tab must beat background tab");

  // When foreground tab is blocked by autoplay, background tab plays fallback ONCE.
  const fallbackWinners = [];
  const [bgRes2, fgRes2] = await Promise.all([
    bgTab.claim("sound", "reply:$prio-2", async () => {
      fallbackWinners.push("bg");
      return true;
    }),
    fgTab.claim("sound", "reply:$prio-2", async () => {
      fallbackWinners.push("fg-blocked");
      return false;
    }),
  ]);
  assert.equal(fgRes2, false);
  assert.equal(bgRes2, true);
  assert.deepEqual(fallbackWinners, ["fg-blocked", "bg"]);

  // HTTP / insecure origin (no navigator.locks): foreground still wins, single audible output.
  const httpClaims = createClaimStore();
  const httpBg = createWebNotificationCoordinator({
    storage: createStorage(),
    locks: undefined,
    claimStore: httpClaims,
    tabId: "http-bg",
    documentObject: bgDoc,
    isAudioUnlocked: () => false,
    backgroundSoundYieldMs: 35,
  });
  const httpFg = createWebNotificationCoordinator({
    storage: createStorage(),
    locks: undefined,
    claimStore: httpClaims,
    tabId: "http-fg",
    documentObject: fgDoc,
    isAudioUnlocked: () => true,
    backgroundSoundYieldMs: 35,
  });
  const httpWinners = [];
  const [hBg, hFg] = await Promise.all([
    httpBg.claim("sound", "reply:$http-1", async () => {
      httpWinners.push("http-bg");
      return true;
    }),
    httpFg.claim("sound", "reply:$http-1", async () => {
      httpWinners.push("http-fg");
      return true;
    }),
  ]);
  assert.equal(hFg, true);
  assert.equal(hBg, false);
  assert.deepEqual(httpWinners, ["http-fg"]);
});

test("T3 (CP-08): cross-browser audio asset selection (Safari MP3 fallback), first-gesture unlock, media_error rebuild & wake self-healing", async () => {
  // Real bundled assets must both exist and be non-empty.
  const oggPath = join(repoRoot, "dev/client/web-chat/public/sound/notification.ogg");
  const mp3Path = join(repoRoot, "dev/client/web-chat/public/sound/notification.mp3");
  assert.ok(existsSync(oggPath) && statSync(oggPath).size > 1000, "notification.ogg present");
  assert.ok(existsSync(mp3Path) && statSync(mp3Path).size > 1000, "notification.mp3 present");

  // Safari probe: Ogg unsupported (""), MP3 supported ("probably").
  const safariSources = selectWebNotificationSoundSources(
    { oggUrl: "/sound/notification.ogg", mp3Url: "/sound/notification.mp3" },
    {
      canPlayType: (mime) => (mime.includes("mpeg") ? "probably" : ""),
    }
  );
  assert.deepEqual(safariSources, ["/sound/notification.mp3"]);

  // Chrome/Firefox probe: both supported -> Ogg first, MP3 backup.
  const chromeSources = selectWebNotificationSoundSources(
    { oggUrl: "/sound/notification.ogg", mp3Url: "/sound/notification.mp3" },
    {
      canPlayType: (mime) => (mime.includes("ogg") || mime.includes("mpeg") ? "probably" : ""),
    }
  );
  assert.deepEqual(chromeSources, ["/sound/notification.ogg", "/sound/notification.mp3"]);

  // Safari player plays MP3 with status "played" (never misclassified as blocked_by_browser),
  // unlocks on pointerdown, and self-heals on visibilitychange/pageshow after media error.
  const createdAudio = [];
  const winListeners = new Map();
  const docListeners = new Map();
  const fakeWindow = {
    addEventListener: (name, fn) => winListeners.set(name, fn),
    removeEventListener: (name) => winListeners.delete(name),
  };
  const fakeDoc = {
    visibilityState: "visible",
    addEventListener: (name, fn) => docListeners.set(name, fn),
    removeEventListener: (name) => docListeners.delete(name),
  };
  const statuses = [];
  let failNextPlayWithMediaError = false;
  const player = createWebNotificationAudioPlayer({
    oggUrl: "/sound/notification.ogg",
    mp3Url: "/sound/notification.mp3",
    windowObject: fakeWindow,
    documentObject: fakeDoc,
    onStatus: (s) => statuses.push(s),
    createAudio: (src) => {
      const instance = {
        src,
        muted: false,
        error: null,
        networkState: 1,
        paused: false,
        canPlayType: (mime) => (mime.includes("mpeg") ? "probably" : ""),
        addEventListener() {},
        pause() {
          this.paused = true;
        },
        play: () => {
          if (failNextPlayWithMediaError) {
            failNextPlayWithMediaError = false;
            const err = Object.assign(new Error("MEDIA_ERR_DECODE"), { name: "NotSupportedError" });
            instance.error = { code: 3 };
            return Promise.reject(err);
          }
          return Promise.resolve();
        },
      };
      if (src) createdAudio.push(instance);
      return instance;
    },
  });

  const unbind = player.bindLifecycle();
  assert.equal(player.isUnlocked(), false);
  // Simulate first user gesture -> unlocks player on Safari MP3 source!
  winListeners.get("pointerdown")?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(player.isUnlocked(), true);
  assert.equal(createdAudio[0].src, "/sound/notification.mp3");

  // Play succeeds on Safari MP3.
  assert.equal(await player.play(), true);
  assert.deepEqual(statuses, ["played"]);

  // Simulate post-sleep broken element (NETWORK_NO_SOURCE=3) -> visibilitychange rebuilds proactively!
  createdAudio[createdAudio.length - 1].networkState = 3;
  const countBeforeWake = createdAudio.length;
  docListeners.get("visibilitychange")?.();
  assert.equal(createdAudio.length, countBeforeWake + 1, "wake must rebuild broken audio instance");
  assert.equal(await player.play(), true, "alert after sleep/wake plays without reload");

  // Media error records media_error (not blocked_by_browser) and rebuilds cleanly on next play!
  failNextPlayWithMediaError = true;
  assert.equal(await player.play(), false);
  assert.equal(statuses.at(-1), "media_error");
  assert.equal(await player.play(), true, "next play after media_error self-heals via fresh instance");

  // Browser capability diagnostic round-trips media_error and timeout cleanly.
  const diagStorage = createStorage();
  recordBrowserNotificationSoundStatus("timeout", { storage: diagStorage });
  assert.equal(readBrowserNotificationSoundStatus({ enabled: true, storage: diagStorage }), "timeout");
  assert.equal(readBrowserNotificationSoundStatus({ enabled: false, storage: diagStorage }), "disabled");
  recordBrowserNotificationSoundStatus("media_error", { storage: diagStorage });
  const cap = resolveBrowserNotificationCapability({
    windowObject: {
      Notification: Object.assign(function Notification() {}, {
        permission: "granted",
        requestPermission: async () => "granted",
      }),
      isSecureContext: true,
      localStorage: diagStorage,
      location: { origin: "https://host.example", hostname: "host.example", protocol: "https:" },
    },
    navigatorObject: {},
    optionalSoundEnabled: true,
  });
  assert.equal(cap.optionalSoundState, "media_error");

  unbind();
  player.dispose();
});

test("T4 (CP-07): cross-tab watched Mail suppresses Mail alerts consistently across tabs while unrelated Mail still alerts", () => {
  const storage = createStorage();
  let clock = 10_000;
  const tabA = createWebNotificationCoordinator({
    storage,
    claimStore: createClaimStore(),
    now: () => clock,
    tabId: "tab-mail",
  });
  const tabB = createWebNotificationCoordinator({
    storage,
    claimStore: createClaimStore(),
    now: () => clock,
    tabId: "tab-sessions",
  });

  tabA.setWatchedMail("mail-42");
  assert.deepEqual(tabB.getWatchedMailIds(), ["mail-42"]);
  assert.deepEqual(
    decideWebNotificationPresentation({
      mailId: "mail-42",
      watchedMailIds: tabB.getWatchedMailIds(),
      bannerEnabled: true,
      soundEnabled: true,
    }),
    { banner: false, sound: false, watched: true }
  );
  assert.deepEqual(
    decideWebNotificationPresentation({
      mailId: "mail-99",
      watchedMailIds: tabB.getWatchedMailIds(),
      bannerEnabled: true,
      soundEnabled: true,
    }),
    { banner: true, sound: true, watched: false }
  );
  tabA.setWatchedMail("");
  assert.deepEqual(tabB.getWatchedMailIds(), []);
});

test("T5 (CP-09): real isolated Host WS feeds replay in order BEFORE status, survive mid-replay disconnect with zero drops, keep first-connect zero-replay, and respect auth-disconnect on resume()", async () => {
  // Part A: Client controller mid-replay disconnect (both new replay-first Host AND legacy status-first Host) + auth disconnect blocks resume().
  for (const serverOrder of ["replay_first_then_status", "legacy_status_first"]) {
    const sockets = [];
    class FakeWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      constructor(url) {
        this.url = url;
        this.readyState = FakeWebSocket.CONNECTING;
        sockets.push(this);
      }
      open(frames) {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.();
        for (const frame of frames) {
          if (this.readyState !== FakeWebSocket.OPEN) break;
          this.onmessage?.({ data: JSON.stringify(frame) });
        }
      }
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }
    const timers = [];
    const received = [];
    let clock = 1000;
    const feed = createHostNotificationFeedController({
      pathname: "/notifications/mail",
      payloadType: "mail_notification",
      onPayload: (payload) => received.push(payload.feed_seq),
      WebSocketCtor: FakeWebSocket,
      getLocation: () => ({ protocol: "https:", host: "host.example" }),
      setTimeoutImpl: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimeoutImpl: () => {},
      now: () => clock,
    });

    // First connect: baseline seq=1, zero pre-connect replay.
    feed.connect();
    assert.equal(sockets[0].url, "wss://host.example/notifications/mail");
    sockets[0].open([
      { type: "status", feed_instance: "inst-1", feed_seq: 1, replay_complete: true },
      { type: "feed.heartbeat", feed_instance: "inst-1", feed_seq: 1 },
    ]);
    // Disconnect while 4 events (seq 2,3,4,5) happen on Host.
    sockets[0].close();
    while (timers.length) timers.shift()();

    // Reconnect #1 with after=1, drop midway after processing seq 2 & 3 (0 < 2 < 4)!
    assert.equal(sockets[1].url, "wss://host.example/notifications/mail?instance=inst-1&after=1");
    const partialFrames =
      serverOrder === "replay_first_then_status"
        ? [
            { type: "mail_notification", feed_instance: "inst-1", feed_seq: 2 },
            { type: "mail_notification", feed_instance: "inst-1", feed_seq: 3 },
          ]
        : [
            { type: "status", feed_instance: "inst-1", feed_seq: 5 },
            { type: "mail_notification", feed_instance: "inst-1", feed_seq: 2 },
            { type: "mail_notification", feed_instance: "inst-1", feed_seq: 3 },
          ];
    sockets[1].open(partialFrames);
    sockets[1].close(); // Cut mid-replay before seq 4, 5!
    while (timers.length) timers.shift()();

    // Reconnect #2 MUST ask after=3 (NOT after=5!) so seq 4 & 5 are NEVER dropped!
    assert.equal(
      sockets[2].url,
      "wss://host.example/notifications/mail?instance=inst-1&after=3",
      `[${serverOrder}] mid-replay cut must resume at after=3`
    );
    sockets[2].open([
      { type: "mail_notification", feed_instance: "inst-1", feed_seq: 4 },
      { type: "mail_notification", feed_instance: "inst-1", feed_seq: 5 },
      { type: "status", feed_instance: "inst-1", feed_seq: 5, replay_complete: true },
    ]);
    assert.deepEqual(received, [2, 3, 4, 5], `[${serverOrder}] exact ordered delivery with zero drops or dupes`);

    // Wake resume() replaces a silent socket (>12s silence since last frame).
    clock += 20_000;
    const beforeResumeSockets = sockets.length;
    assert.equal(feed.resume(), true);
    assert.equal(sockets.length, beforeResumeSockets + 1);
    assert.equal(sockets.at(-1).url, "wss://host.example/notifications/mail?instance=inst-1&after=5");

    // Logout / revocation disconnect + resetCursor: resume() MUST NOT reconnect!
    feed.disconnect();
    feed.resetCursor();
    const afterDisconnectCount = sockets.length;
    assert.equal(feed.resume(), false, "resume() after auth disconnect must be a strict no-op");
    assert.equal(sockets.length, afterDisconnectCount, "zero reconnect sockets after logout/revocation");
    feed.close();
  }

  // Part B: Real isolated scratch Host server proof across `/notifications/agent` & `/notifications/mail`!
  const configDir = process.env.OYSTERUN_CONFIG_DIR;
  assert(configDir, "run through production_isolation_runner (scratch OYSTERUN_CONFIG_DIR)");
  assert(!configDir.endsWith("/.oysterun"), "refusing non-scratch config dir");
  mkdirSync(configDir, { recursive: true });

  const serverProbe = createNetServer();
  await new Promise((resolve, reject) => {
    serverProbe.once("error", reject);
    serverProbe.listen(0, "127.0.0.1", resolve);
  });
  const port = serverProbe.address().port;
  await new Promise((resolve) => serverProbe.close(resolve));
  assert.notEqual(port, 8802);

  const password = randomBytes(18).toString("base64url");
  const browseRoot = mkdtempSync(join(tmpdir(), "p870-ws-browse-"));
  writeFileSync(
    join(configDir, "config.json"),
    JSON.stringify(
      {
        port,
        display_name: "P870 WS Test Host",
        dashboard_user: "p870",
        dashboard_password_hash: hashDashboardPassword(password),
        default_browse_path: browseRoot,
      },
      null,
      2
    ),
    { mode: 0o600 }
  );

  const base = `http://127.0.0.1:${port}`;
  const logPath = join(configDir, "p870-ws-server.log");
  const logFd = openSync(logPath, "a");
  const host = spawn(process.execPath, ["server.mjs"], {
    cwd: hostServiceDir,
    env: { ...process.env, OYSTERUN_PORT: String(port), OYSTERUN_BOUNDARY_TEST: "1" },
    stdio: ["ignore", logFd, logFd],
  });
  closeSync(logFd);

  const { WebSocket: WsClient } = await import("ws");

  const connectAndReadFrames = (url, headers, stopPredicate, timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      const ws = new WsClient(url, { headers });
      const frames = [];
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`WS timeout on ${url}; got ${JSON.stringify(frames)}`));
      }, timeoutMs);
      ws.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      ws.on("message", (raw) => {
        const parsed = JSON.parse(String(raw));
        frames.push(parsed);
        if (stopPredicate(frames, ws)) {
          clearTimeout(timer);
          ws.close();
          resolve(frames);
        }
      });
    });

  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (host.exitCode !== null) {
        throw new Error(`scratch Host exited:\n${readFileSync(logPath, "utf8").slice(-2000)}`);
      }
      try {
        if ((await fetch(`${base}/health`)).ok) break;
      } catch {}
      if (Date.now() > deadline) throw new Error("scratch Host health timeout");
      await new Promise((r) => setTimeout(r, 200));
    }

    const login = await fetch(`${base}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const wsHeaders = {
      Authorization: `Bearer ${token}`,
      Origin: base,
    };

    // Emit 1 pre-connect Agent notification so first connect proves ZERO backlog replay!
    // Without Cloud push configured, Host broadcasts to Web feeds first and returns 409.
    const preSend = await fetch(`${base}/notifications/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        dedupe_key: "p870-ws-preconnect",
        title: "Pre-connect",
        body: "Must not replay on first connect",
      }),
    });
    assert.ok([200, 409].includes(preSend.status), `unexpected status ${preSend.status}`);

    // 1. First connect (no cursor) -> ONLY status frame (zero replay of pre-connect event).
    const firstFramesRaw = await connectAndReadFrames(
      `ws://127.0.0.1:${port}/notifications/agent`,
      wsHeaders,
      (frames) => frames.some((f) => f.type === "status")
    );
    const firstFrames = firstFramesRaw.filter((f) => f.type !== "feed.heartbeat");
    assert.equal(firstFrames.length, 1);
    assert.equal(firstFrames[0].type, "status");
    assert.equal(firstFrames[0].replay_complete, true);
    const instance = firstFrames[0].feed_instance;
    const baseSeq = firstFrames[0].feed_seq;
    assert.ok(instance && baseSeq >= 1);

    // Emit 3 new Agent notifications while disconnected!
    for (const label of ["Missed-1", "Missed-2", "Missed-3"]) {
      const sendRes = await fetch(`${base}/notifications/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          dedupe_key: `p870-ws-${label.toLowerCase()}`,
          title: label,
          body: `Body ${label}`,
        }),
      });
      assert.ok([200, 409].includes(sendRes.status), `unexpected status ${sendRes.status}`);
    }

    // 2. Reconnect with ?instance=...&after=baseSeq -> MUST emit 3 agent_notification frames FIRST,
    //    followed by status { replay_complete: true } LAST!
    const replayFramesRaw = await connectAndReadFrames(
      `ws://127.0.0.1:${port}/notifications/agent?instance=${encodeURIComponent(instance)}&after=${baseSeq}`,
      wsHeaders,
      (frames) => frames.some((f) => f.type === "status")
    );
    const replayFrames = replayFramesRaw.filter((f) => f.type !== "feed.heartbeat");
    assert.deepEqual(
      replayFrames.map((f) => f.type),
      ["agent_notification", "agent_notification", "agent_notification", "status"],
      "real Host WS MUST deliver all replayed events BEFORE status"
    );
    assert.deepEqual(
      replayFrames.slice(0, 3).map((f) => f.candidate.title),
      ["Missed-1", "Missed-2", "Missed-3"]
    );
    assert.deepEqual(
      replayFrames.slice(0, 3).map((f) => f.feed_seq),
      [baseSeq + 1, baseSeq + 2, baseSeq + 3]
    );
    assert.equal(replayFrames[3].replay_complete, true);
    assert.equal(replayFrames[3].feed_seq, baseSeq + 3);

    // Part C (T6): Real Chromium browser verification on this isolated scratch Host:
    // - Verifies HTTP 200 on both /app/chat-assets/public/sound/notification.ogg and notification.mp3
    // - Verifies zero UI drift on Host Preferences Notification section
    // - Verifies Send test notification obeys SAVED notification_sound_web_enabled despite conflicting
    //   legacy Cinny localStorage['settings'] and opposite dirty draft, with 0 PUT writes
    const oggRes = await fetch(`${base}/app/chat-assets/public/sound/notification.ogg`);
    const mp3Res = await fetch(`${base}/app/chat-assets/public/sound/notification.mp3`);
    assert.equal(oggRes.status, 200, "Host serves notification.ogg");
    assert.ok((await oggRes.arrayBuffer()).byteLength > 1000);
    assert.equal(mp3Res.status, 200, "Host serves notification.mp3 for Safari/WebKit");
    assert.ok((await mp3Res.arrayBuffer()).byteLength > 1000);

    const reqFromWebChat = createRequire(join(repoRoot, "dev/client/web-chat/package.json"));
    const { chromium } = reqFromWebChat("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const browserBase = `http://localhost:${port}`;
      await page.addInitScript(
        ({ authToken }) => {
          window.localStorage.setItem("oysterun_token", authToken);
          window.localStorage.setItem(
            "settings",
            JSON.stringify({ isNotificationSounds: false, showNotifications: false })
          );
          window.__p870 = { notifications: [], audioPlays: [] };
          class FakeNotification {
            static permission = "granted";
            static requestPermission = async () => "granted";
            constructor(title, options) {
              window.__p870.notifications.push({
                title,
                tag: options?.tag || "",
                body: options?.body || "",
              });
            }
            close() {}
          }
          Object.defineProperty(window, "Notification", {
            value: FakeNotification,
            configurable: true,
            writable: true,
          });
          HTMLMediaElement.prototype.play = function patchedPlay() {
            window.__p870.audioPlays.push({
              src: this.currentSrc || this.src || "",
              muted: Boolean(this.muted),
            });
            return Promise.resolve();
          };
        },
        { authToken: token }
      );

      let putPrefCount = 0;
      await page.route("**/dev/preferences", async (route) => {
        if (route.request().method() === "PUT") putPrefCount += 1;
        await route.continue();
      });

      await page.goto(`${browserBase}/app/settings`, { waitUntil: "networkidle" });
      await page.waitForSelector("#host-notification-test-btn", { timeout: 20_000 });
      await page.waitForTimeout(250);

      // Verify exact untouched Notification section UI controls.
      const uiControls = await page.evaluate(() => {
        const sec = document.querySelector("#host-notification-card");
        return {
          exists: Boolean(sec),
          buttons: [...(sec?.querySelectorAll(".browser-notification-actions button:not(.hidden)") || [])].map((b) => ({
            id: b.id,
            text: (b.textContent || "").trim(),
          })),
          toggles: [...(sec?.querySelectorAll('input[type="checkbox"]') || [])].map((el) => ({
            id: el.id,
            checked: el.checked,
          })),
        };
      });
      assert.equal(uiControls.exists, true);
      assert.deepEqual(
        uiControls.toggles,
        [
          { id: "host-notification-web-sound-toggle", checked: true },
          { id: "host-notification-app-sound-toggle", checked: true },
        ],
        "Host Preferences keeps exact P407 dual sound switches (zero UI drift)"
      );
      assert.deepEqual(
        uiControls.buttons,
        [
          { id: "host-notification-recheck-btn", text: "Re-check" },
          { id: "host-notification-test-btn", text: "Send test notification" },
        ],
        "Host Preferences keeps exact notification action buttons (zero UI drift)"
      );

      if (process.env.P870_SCREENSHOT_PATH) {
        await page
          .locator("#host-notification-card")
          .screenshot({ path: process.env.P870_SCREENSHOT_PATH });
      }

      // 1. Saved ON + dirty draft OFF -> click Send test notification -> 1 banner + audible sound + played status, 0 PUT writes!
      await page.locator("#host-notification-web-sound-toggle").click();
      assert.equal(await page.locator("#host-notification-web-sound-toggle").isChecked(), false);
      await page.locator("#host-notification-test-btn").click();
      await page.waitForTimeout(300);
      const afterSavedOnTest = await page.evaluate(() => ({
        notifications: window.__p870.notifications,
        audiblePlays: window.__p870.audioPlays.filter((p) => !p.muted),
        soundStatus: window.localStorage.getItem("oysterun-browser-notification-sound-status-v1"),
        draftChecked: document.querySelector("#host-notification-web-sound-toggle")?.checked,
      }));
      assert.equal(afterSavedOnTest.notifications.length, 1);
      assert.match(afterSavedOnTest.notifications[0].tag, /^test:/);
      assert.ok(afterSavedOnTest.audiblePlays.length >= 1, "plays shared root audio despite legacy localStorage=false and draft OFF");
      assert.equal(afterSavedOnTest.soundStatus, "played");
      assert.equal(afterSavedOnTest.draftChecked, false, "dirty draft remains OFF");
      assert.equal(putPrefCount, 0, "zero PUT /dev/preferences on Send test notification");

      // 2. Save OFF -> toggle dirty draft ON -> click Send test notification -> 1 banner, 0 new audible plays, 0 extra PUTs!
      await page.locator("#host-preferences-save-btn").click();
      await page.waitForTimeout(300);
      assert.equal(putPrefCount, 1);
      const playsBeforeSavedOffTest = await page.evaluate(
        () => window.__p870.audioPlays.filter((p) => !p.muted).length
      );
      await page.locator("#host-notification-web-sound-toggle").click();
      assert.equal(await page.locator("#host-notification-web-sound-toggle").isChecked(), true);
      await page.locator("#host-notification-test-btn").click();
      await page.waitForTimeout(300);
      const afterSavedOffTest = await page.evaluate(() => ({
        notifications: window.__p870.notifications,
        audiblePlays: window.__p870.audioPlays.filter((p) => !p.muted),
        draftChecked: document.querySelector("#host-notification-web-sound-toggle")?.checked,
      }));
      assert.equal(afterSavedOffTest.notifications.length, 2, "banner still shown when saved sound OFF");
      assert.equal(
        afterSavedOffTest.audiblePlays.length,
        playsBeforeSavedOffTest,
        "zero audible play when Host saved sound is OFF despite dirty draft ON"
      );
      assert.equal(afterSavedOffTest.draftChecked, true, "dirty draft remains ON");
      assert.equal(putPrefCount, 1, "still zero extra PUT writes on Send test notification");
    } finally {
      await browser.close();
    }
  } finally {
    host.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1200));
    if (host.exitCode === null) host.kill("SIGKILL");
    rmSync(browseRoot, { recursive: true, force: true });
  }
});
