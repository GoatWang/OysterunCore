// P403 final requirement table for web pages (desktop and mobile browsers):
// the cross-tab decision (one sound, one banner per notification; no banner
// while a tab watches the reply's Session), the Host feed candidates the Chat
// page reads, and the in-page target of a notification click (E).
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const load = (path) => import(pathToFileURL(join(root, path)).href);
const coordination = await load("dev/client/notifications/web-notification-coordination.mjs");
const target = await load("dev/client/notifications/notification-open-target.mjs");
const { createWebNotificationCoordinator, decideWebNotificationPresentation, isDocumentWatched, playWebNotificationSound, webNotificationClaimId, WEB_NOTIFICATION_CLAIM_TTL_MS, WEB_NOTIFICATION_WATCHING_TTL_MS } = coordination;

const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One origin's localStorage, shared by every tab.
function createStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key)
  };
}
// The origin's IndexedDB claim store (consistent across tabs), in memory.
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
    size: () => map.size
  };
}
// navigator.locks for one origin: exclusive per lock name, FIFO (P870: banner & sound use separate locks).
function createLocks() {
  const tails = new Map();
  return {
    request(name, operation) {
      const prev = tails.get(name) ?? Promise.resolve();
      const run = prev.then(() => operation());
      tails.set(name, run.catch(() => undefined));
      return run;
    }
  };
}

// --- The decision table -----------------------------------------------------
check(
  "reply of a watched Session: sound, no banner (Q1 b)",
  same(
    decideWebNotificationPresentation({
      sessionId: "A",
      watchedSessionIds: ["A"],
      bannerEnabled: true,
      soundEnabled: true
    }),
    { banner: false, sound: true, watched: true }
  ),
  null
);
check(
  "reply of another Session: sound and banner (B, B+, F)",
  same(
    decideWebNotificationPresentation({
      sessionId: "B",
      watchedSessionIds: ["A"],
      bannerEnabled: true,
      soundEnabled: true
    }),
    { banner: true, sound: true, watched: false }
  ),
  null
);
check(
  "Mail / Agent (no Session): sound and banner even while a Chat is watched",
  same(
    decideWebNotificationPresentation({
      sessionId: "",
      watchedSessionIds: ["A"],
      bannerEnabled: true,
      soundEnabled: true
    }),
    { banner: true, sound: true, watched: false }
  ),
  null
);
check(
  "Web sound switch off: no sound; banner unaffected",
  same(
    decideWebNotificationPresentation({
      sessionId: "B",
      watchedSessionIds: [],
      bannerEnabled: true,
      soundEnabled: false
    }),
    { banner: true, sound: false, watched: false }
  ),
  null
);
check(
  "banners off (setting or no permission): no banner; sound unaffected",
  same(
    decideWebNotificationPresentation({
      sessionId: "B",
      watchedSessionIds: [],
      bannerEnabled: false,
      soundEnabled: true
    }),
    { banner: false, sound: true, watched: false }
  ),
  null
);
let decisionError = null;
try {
  decideWebNotificationPresentation({ sessionId: "A" });
} catch (error) {
  decisionError = error;
}
check("the decision requires both settings (fails fast)", decisionError instanceof Error, String(decisionError));

check("watched = tab visible and window focused", isDocumentWatched({ visibilityState: "visible", hasFocus: () => true }) === true && isDocumentWatched({ visibilityState: "visible", hasFocus: () => false }) === false && isDocumentWatched({ visibilityState: "hidden", hasFocus: () => true }) === false, null);
check("claim ids: reply event id, Mail id, Agent key", webNotificationClaimId("reply", "$e") === "reply:$e" && webNotificationClaimId("mail", "m1") === "mail:m1" && webNotificationClaimId("agent", "k") === "agent:k", null);

// --- Cross-tab claims (C) ----------------------------------------------------
{
  const storage = createStorage();
  const locks = createLocks();
  const claimStore = createClaimStore();
  let clock = 1_000_000;
  const now = () => clock;
  const tab1 = createWebNotificationCoordinator({
    storage,
    locks,
    claimStore,
    now,
    tabId: "t1"
  });
  const tab2 = createWebNotificationCoordinator({
    storage,
    locks,
    claimStore,
    now,
    tabId: "t2"
  });
  const effects = [];
  const play = (tab) => () => {
    effects.push(tab);
    return true;
  };
  const [a, b] = await Promise.all([tab1.claim("sound", "reply:$e1", play("t1")), tab2.claim("sound", "reply:$e1", play("t2"))]);
  check("two tabs, one reply: exactly one tab plays the sound", a !== b && effects.length === 1, { a, b, effects });
  const banner = await tab2.claim("banner", "reply:$e1", () => true);
  check("sound and banner are claimed separately", banner === true, banner);

  const blocked = await tab1.claim("sound", "reply:$e2", () => false);
  const next = await tab2.claim("sound", "reply:$e2", () => true);
  check("a tab whose autoplay is blocked leaves the sound to the next tab", blocked === false && next === true, { blocked, next });

  clock += WEB_NOTIFICATION_CLAIM_TTL_MS + 1;
  const again = await tab1.claim("sound", "reply:$e1", () => true);
  check("claims expire (pruned, bounded storage)", again === true && claimStore.size() === 1, { again, size: claimStore.size() });

  tab1.setWatchedSession("A");
  check("a watched Session is visible to every tab", same(tab2.getWatchedSessionIds(), ["A"]), tab2.getWatchedSessionIds());
  tab1.setWatchedSession("");
  check("leaving the Chat (blur, hide, close) clears it", same(tab2.getWatchedSessionIds(), []), tab2.getWatchedSessionIds());
  tab1.setWatchedSession("A");
  clock += WEB_NOTIFICATION_WATCHING_TTL_MS + 1;
  check("a crashed tab's watch record expires", same(tab2.getWatchedSessionIds(), []), tab2.getWatchedSessionIds());
}

// --- Mixed tabs: Chat A, Chat B and the Sessions list (HP case 5) -----------
{
  const storage = createStorage();
  const locks = createLocks();
  const claimStore = createClaimStore();
  const tabs = ["chatA", "chatB", "sessions"].map((tabId) => ({
    tabId,
    coordinator: createWebNotificationCoordinator({
      storage,
      locks,
      claimStore,
      tabId
    })
  }));
  const [chatA] = tabs;
  let sounds = 0;
  let banners = 0;
  let soundEnabled = true;
  async function deliver(claimId, sessionId) {
    // Every tab receives the notification (Matrix timeline or Host feed) and
    // runs the same decision.
    await Promise.all(
      tabs.map(async ({ coordinator }) => {
        const decision = decideWebNotificationPresentation({
          sessionId,
          watchedSessionIds: coordinator.getWatchedSessionIds(),
          bannerEnabled: true,
          soundEnabled
        });
        await Promise.all([
          decision.sound
            ? coordinator.claim("sound", claimId, () => {
                sounds += 1;
                return true;
              })
            : undefined,
          decision.banner
            ? coordinator.claim("banner", claimId, () => {
                banners += 1;
                return true;
              })
            : undefined
        ]);
      })
    );
    const counts = { sounds, banners };
    sounds = 0;
    banners = 0;
    return counts;
  }
  chatA.coordinator.setWatchedSession("A");
  check("Chat A watched, A replies: 1 sound, 0 banners in all tabs together", same(await deliver("reply:$a1", "A"), { sounds: 1, banners: 0 }), null);
  check("Chat A watched, B replies: 1 sound, 1 banner", same(await deliver("reply:$b1", "B"), { sounds: 1, banners: 1 }), null);
  chatA.coordinator.setWatchedSession("");
  check("Chat A in the background, A replies: 1 sound, 1 banner", same(await deliver("reply:$a2", "A"), { sounds: 1, banners: 1 }), null);
  check("Mail: 1 sound, 1 banner", same(await deliver("mail:m1", ""), { sounds: 1, banners: 1 }), null);
  check("Agent notification: 1 sound, 1 banner", same(await deliver("agent:k1", ""), { sounds: 1, banners: 1 }), null);
  check("the same reply delivered again (feed and Matrix) adds no sound or banner", same(await deliver("reply:$a2", "A"), { sounds: 0, banners: 0 }), null);
  soundEnabled = false;
  check("Web sound switch off: 0 sounds, banner still 1", same(await deliver("reply:$b2", "B"), { sounds: 0, banners: 1 }), null);
}

// --- The HP case 5b race: tab processes see their own (stale) localStorage --------
{
  const claimStore = createClaimStore();
  const locks = createLocks();
  const tabs = [1, 2, 3].map((n) =>
    createWebNotificationCoordinator({
      storage: createStorage(),
      locks,
      claimStore,
      tabId: `t${n}`
    })
  );
  let banners = 0;
  await Promise.all(
    tabs.map((tab) =>
      tab.claim("banner", "agent:k1", () => {
        banners += 1;
        return true;
      })
    )
  );
  check("three tabs with separate localStorage views, one Agent notification: 1 banner (claims are not in localStorage)", banners === 1, banners);
}

// --- No Web Locks (insecure origin): one atomic claim; a failed effect gives it back --
{
  const claimStore = createClaimStore();
  const tabs = [1, 2].map((n) =>
    createWebNotificationCoordinator({
      storage: createStorage(),
      locks: undefined,
      claimStore,
      tabId: `t${n}`
    })
  );
  let banners = 0;
  await Promise.all(
    tabs.map((tab) =>
      tab.claim("banner", "reply:$x", async () => {
        banners += 1;
        return true;
      })
    )
  );
  check("no Web Locks: two tabs, one claim", banners === 1, banners);
  const failed = await tabs[0].claim("sound", "reply:$y", () => false);
  const retried = await tabs[1].claim("sound", "reply:$y", () => true);
  check("no Web Locks: a blocked effect returns the claim to a later tab", failed === false && retried === true, { failed, retried });
}

// --- Page sound --------------------------------------------------------------
{
  const statuses = [];
  const played = await playWebNotificationSound({ play: () => Promise.resolve() }, { onStatus: (s) => statuses.push(s) });
  const blocked = await playWebNotificationSound({ play: () => Promise.reject(Object.assign(new Error("NotAllowedError"), { name: "NotAllowedError" })) }, { onStatus: (s) => statuses.push(s) });
  let pausedOnTimeout = false;
  const hung = await playWebNotificationSound({ play: () => new Promise(() => {}), pause: () => { pausedOnTimeout = true; } }, { onStatus: (s) => statuses.push(s), timeoutMs: 20 });
  const mediaFailed = await playWebNotificationSound({ play: () => Promise.reject(Object.assign(new Error("Format not supported"), { name: "NotSupportedError" })) }, { onStatus: (s) => statuses.push(s) });
  check("page sound: true when it plays, false when blocked, timed out (paused) or media_error; status recorded", played === true && blocked === false && hung === false && pausedOnTimeout === true && mediaFailed === false && same(statuses, ["played", "blocked_by_browser", "timeout", "media_error"]), { played, blocked, hung, pausedOnTimeout, mediaFailed, statuses });
}

// --- Host feed candidates read by the Chat page (B, Agent) -------------------
{
  const reply = target.normalizeHostReplyNotificationCandidate({
    source: "matrix_committed_event",
    matrixEventId: "$e",
    sessionId: "S1",
    title: "Session one",
    body: "Done",
    url: "/app/sessions/S1/chat"
  });
  check(
    "reply candidate keeps Session, event, title, body, url",
    same(reply, {
      kind: "reply",
      id: "$e",
      sessionId: "S1",
      matrixEventId: "$e",
      title: "Session one",
      body: "Done",
      url: "/app/sessions/S1/chat"
    }),
    reply
  );
  const mailPageReply = target.normalizeHostReplyNotificationCandidate({
    source: "matrix_committed_event",
    matrixEventId: "$mail-page-event",
    sessionId: "Session from Mail",
    title: "Session from Mail",
    body: "Done",
    url: "/app/mail"
  });
  check(
    "Mail page Session reply targets its Chat instead of the current Mail route",
    mailPageReply?.url === "/app/sessions/Session%20from%20Mail/chat",
    mailPageReply
  );
  check(
    "Session reply URL uses the current page only before a Session is known",
    target.resolveSessionReplyNotificationUrl({
      sessionId: "S1",
      fallbackUrl: "/app/mail"
    }) === "/app/sessions/S1/chat" &&
      target.resolveSessionReplyNotificationUrl({
        sessionId: "",
        fallbackUrl: "/app/mail"
      }) === "/app/mail",
    null
  );
  check(
    "reply candidate without title, event or Session is ignored",
    target.normalizeHostReplyNotificationCandidate({
      source: "matrix_committed_event",
      matrixEventId: "$e",
      sessionId: "S1",
      body: "x"
    }) === null &&
      target.normalizeHostReplyNotificationCandidate({
        source: "mail_item_committed",
        matrixEventId: "$e",
        sessionId: "S1",
        title: "t",
        body: "x"
      }) === null,
    null
  );
  const mail = target.normalizeHostMailNotificationCandidate({
    source: "mail_item_committed",
    mailId: "m1",
    summary: "Daily report"
  });
  check(
    "Mail candidate: id, default title, summary body, Mail route",
    same(mail, {
      kind: "mail",
      id: "m1",
      sessionId: "",
      title: "Oysterun Mail",
      body: "Daily report",
      url: "/app/mail/m1"
    }),
    mail
  );
  check(
    "Mail candidate outside /app/mail/ is ignored",
    target.normalizeHostMailNotificationCandidate({
      source: "mail_item_committed",
      mailId: "m1",
      url: "/app/sessions"
    }) === null,
    null
  );
  const agent = target.normalizeHostAgentNotificationCandidate({
    key: "k1",
    title: "",
    body: "Hello",
    url: "https://evil.example/"
  });
  check(
    "Agent candidate: default title, only /app routes",
    same(agent, {
      kind: "agent",
      id: "k1",
      sessionId: "",
      title: "Oysterun",
      body: "Hello",
      url: "/app"
    }),
    agent
  );
}

// --- Notification click target (E) -------------------------------------------
check(
  "Chat A open, B's notification: switch to B's Chat",
  target.resolveInPageNotificationPath({
    currentSessionId: "A",
    sessionId: "B",
    focusEventId: "$b"
  }) === "/app/sessions/B/chat",
  null
);
check(
  "Chat A open, A's notification: only scroll to the message",
  target.resolveInPageNotificationPath({
    currentSessionId: "A",
    sessionId: "A",
    focusEventId: "$a"
  }) === "/app/sessions/A/chat?focus_event_id=%24a",
  null
);
check(
  "Chat A open, A's notification without a message id: nothing",
  target.resolveInPageNotificationPath({
    currentSessionId: "A",
    sessionId: "A"
  }) === "",
  null
);
check(
  "service worker posts in-page open for every warm /app client and only a Chat target",
  same(
    target.buildNotificationOpenMessage({
      clientUrl: "https://h/app/sessions/A/chat",
      targetUrl: "https://h/app/sessions/B/chat",
      data: { session_id: "B", focus_event_id: "$b" }
    }),
    {
      type: "oysterunNotificationOpen",
      session_id: "B",
      focus_event_id: "$b",
      url: "https://h/app/sessions/B/chat"
    }
  ) &&
    same(
      target.buildNotificationOpenMessage({
        clientUrl: "https://h/app/sessions",
        targetUrl: "https://h/app/sessions/B/chat",
        data: {}
      }),
      {
        type: "oysterunNotificationOpen",
        session_id: "B",
        focus_event_id: "",
        url: "https://h/app/sessions/B/chat"
      }
    ) &&
    target.buildNotificationOpenMessage({
      clientUrl: "https://h/app/sessions/A/chat",
      targetUrl: "https://h/app/mail/m1",
      data: {}
    }) === null &&
    same(
      target.buildNotificationOpenMessage({
        clientUrl: "https://h/app/sessions/A/loop",
        targetUrl: "https://h/app/sessions/B/chat",
        data: {}
      }),
      {
        type: "oysterunNotificationOpen",
        session_id: "B",
        focus_event_id: "",
        url: "https://h/app/sessions/B/chat"
      }
    ) &&
    target.buildNotificationOpenMessage({
      clientUrl: "https://h/sites/demo",
      targetUrl: "https://h/app/sessions/B/chat",
      data: {}
    }) === null,
  null
);

const failed = results.filter((result) => !result.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
if (failed.length) process.exit(1);
