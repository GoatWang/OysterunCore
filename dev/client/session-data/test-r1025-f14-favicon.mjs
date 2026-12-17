import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  createOysterunUnreadFaviconController,
  decideOysterunUnreadFavicon,
  unreadCompletedReplies,
} from "./completed-unread-favicon.mjs";
import {
  WEB_FAVICON_FOCUS_TTL_MS,
  createIndexedDbFaviconStore,
  createWebFaviconCoordinator,
} from "../notifications/web-favicon-coordination.mjs";

// R1025-F14 (Owner, recorded 518e5e6): the red favicon dot shows on every Oysterun browser tab while a Session
// is unread and no Oysterun page has focus. Focusing any Oysterun page removes it everywhere; afterwards it
// reappears only for a reply that arrives after that; read state is unchanged; nothing in the iOS App.
// Several tabs share one IndexedDB (fake-indexeddb) and a real BroadcastChannel, as browser tabs of one origin do.
const { IDBFactory } = await import(
  new URL("../web-chat/node_modules/fake-indexeddb/build/esm/index.js", import.meta.url).href
);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => wait(60);

const preview = (sessionId, unread, seq) => ({
  session_id: sessionId,
  status: "ready",
  completed_unread_status: "ready",
  has_unread_completed_message: unread,
  latest_completed_stream_seq: seq,
  read_through_stream_seq: unread ? seq - 1 : seq,
});

// The Host's unread truth; every tab's Session data reads it (like the batched decoration request).
function createHost() {
  const sessions = new Map();
  const tabs = new Set();
  return {
    tabs,
    reply(sessionId) {
      const seq = (sessions.get(sessionId)?.seq || 0) + 1;
      sessions.set(sessionId, { seq, unread: true });
      for (const tab of tabs) tab.refresh();
    },
    read(sessionId) {
      sessions.get(sessionId).unread = false;
      for (const tab of tabs) tab.refresh();
    },
    previews: () => [...sessions].map(([id, s]) => preview(id, s.unread, s.seq)),
  };
}

function createTab(host, name, factory, { browserFocus }) {
  const listeners = new Set();
  const windowListeners = new Map();
  const documentListeners = new Map();
  let snapshot = { decoration_status: "loading", previews: [] };
  let href = "logo";
  const documentRef = {
    visibilityState: "visible",
    hasFocus: () => browserFocus.tab === name,
    addEventListener: (type, fn) => documentListeners.set(type, fn),
    removeEventListener: (type) => documentListeners.delete(type),
  };
  const windowRef = {
    addEventListener: (type, fn) => windowListeners.set(`${type}:${windowListeners.size}`, [type, fn]),
    removeEventListener() {},
  };
  const coordinator = createWebFaviconCoordinator({
    store: createIndexedDbFaviconStore(factory),
    tabId: name,
  });
  const controller = createOysterunUnreadFaviconController({
    coordinator,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    apply: (displayed) => {
      href = displayed ? "dot" : "logo";
    },
    documentRef,
    windowRef,
  });
  const tab = {
    name,
    get dot() {
      return href === "dot";
    },
    refresh() {
      snapshot = { decoration_status: "ready", previews: host.previews() };
      listeners.forEach((listener) => listener(snapshot));
    },
    fire(type) {
      for (const [eventType, fn] of windowListeners.values()) if (eventType === type) fn();
    },
    close() {
      controller.stop();
      coordinator.close();
      host.tabs.delete(tab);
    },
    coordinator,
  };
  host.tabs.add(tab);
  controller.start();
  tab.refresh();
  return tab;
}

// One browser: at most one tab has focus; `null` means another application has it.
function createBrowser() {
  const factory = new IDBFactory();
  const host = createHost();
  const browserFocus = { tab: null };
  const tabs = {};
  return {
    host,
    tabs,
    open(name) {
      tabs[name] = createTab(host, name, factory, { browserFocus });
      return tabs[name];
    },
    async focus(name) {
      const previous = browserFocus.tab;
      browserFocus.tab = null;
      if (previous) tabs[previous].fire("blur");
      browserFocus.tab = name;
      if (name) tabs[name].fire("focus");
      await settle();
    },
    dots() {
      return Object.fromEntries(Object.entries(tabs).map(([name, tab]) => [name, tab.dot]));
    },
    close() {
      Object.values(tabs).forEach((tab) => tab.close());
    },
  };
}

const allDots = (browser, value) =>
  Object.fromEntries(Object.keys(browser.tabs).map((name) => [name, value]));

test("F14 pure rule: dot only for unread newer than seen, never while focused, null before data", () => {
  const previews = [preview("a", true, 5), preview("b", false, 9), { session_id: "h", status: "ready", completed_unread_status: "not_applicable" }];
  assert.deepEqual(unreadCompletedReplies(previews), [{ session_id: "a", stream_seq: 5 }]);
  const decide = (seen, oysterunFocused, decorationReady = true) =>
    decideOysterunUnreadFavicon({ decorationReady, previews, seen: new Map(seen), oysterunFocused });
  assert.equal(decide([], false), true, "unread, nothing seen, not focused");
  assert.equal(decide([], true), false, "any Oysterun page focused");
  assert.equal(decide([["a", 5]], false), false, "the same unread was seen");
  assert.equal(decide([["a", 4]], false), true, "a newer reply than the seen one");
  assert.equal(decide([], false, false), null, "no data yet: nothing invented");
  assert.throws(() => decideOysterunUnreadFavicon({ decorationReady: true, previews, seen: {}, oysterunFocused: false }));
});

test("F14 tabs: none focused -> dot on every tab; any Oysterun tab focused -> no dot anywhere", async () => {
  const browser = createBrowser();
  try {
    for (const name of ["chatA", "chatB", "sessions", "mail"]) browser.open(name);
    await settle();
    browser.host.reply("x"); // Session X, which is none of the open Chat tabs' own Session
    await settle();
    assert.deepEqual(browser.dots(), allDots(browser, true), "every tab, including Chat A and Chat B");
    await browser.focus("sessions");
    assert.deepEqual(browser.dots(), allDots(browser, false), "removed everywhere at once");
  } finally {
    browser.close();
  }
});

test("F14 B: focus then leave with the same unread -> no dot; a new reply after that -> dot on every tab", async () => {
  const browser = createBrowser();
  try {
    for (const name of ["chatA", "chatB", "sessions", "mail"]) browser.open(name);
    browser.host.reply("x");
    await settle();
    await browser.focus("chatA");
    await browser.focus(null); // the Owner goes to another application; X is still unread
    await wait(400);
    assert.deepEqual(browser.dots(), allDots(browser, false), "the same unread does not bring the dot back");
    browser.host.reply("y");
    await settle();
    assert.deepEqual(browser.dots(), allDots(browser, true), "a new reply after that shows it everywhere");
    browser.host.reply("x"); // a newer reply in X too
    await browser.focus("mail");
    assert.deepEqual(browser.dots(), allDots(browser, false));
    await browser.focus(null);
    await wait(400);
    assert.deepEqual(browser.dots(), allDots(browser, false), "both were seen while Mail had focus");
  } finally {
    browser.close();
  }
});

test("F14: opening the target chat reads it; the dot stays clear and read state is only the Host's", async () => {
  const browser = createBrowser();
  try {
    for (const name of ["chatA", "chatX", "sessions"]) browser.open(name);
    browser.host.reply("x");
    await settle();
    assert.equal(browser.tabs.sessions.dot, true);
    await browser.focus("chatX");
    browser.host.read("x"); // the open Chat X reads it (P250), not the favicon
    await settle();
    await browser.focus(null);
    await wait(400);
    assert.deepEqual(browser.dots(), allDots(browser, false));
  } finally {
    browser.close();
  }
});

test("F14: moving between Oysterun tabs never flashes the dot (300 ms hold)", async () => {
  const browser = createBrowser();
  try {
    for (const name of ["chatA", "chatB", "sessions"]) browser.open(name);
    await browser.focus("chatA");
    browser.host.reply("x"); // arrives while Chat A has focus: seen
    await settle();
    // A new reply arrives in the gap between Chat A's blur and Chat B's focus: it must not flash.
    const seen = [];
    const record = () => seen.push(JSON.stringify(browser.dots()));
    const timer = setInterval(record, 5);
    await browser.focus(null); // Chat A loses focus; every tab knows nothing is focused (60 ms)
    browser.host.reply("w"); // a new reply inside the 300 ms hold
    await wait(20);
    await browser.focus("chatB");
    await wait(100);
    clearInterval(timer);
    assert(seen.every((dots) => !dots.includes("true")), `no dot during the tab switch: ${seen.join(" ")}`);
  } finally {
    browser.close();
  }
});

test("F14: a new reply while no Oysterun tab has focus shows the dot at once in every tab", async () => {
  const browser = createBrowser();
  try {
    for (const name of ["chatA", "sessions", "mail"]) browser.open(name);
    await browser.focus("sessions");
    await browser.focus(null);
    await wait(400);
    assert.deepEqual(browser.dots(), allDots(browser, false), "nothing unread");
    browser.host.reply("y");
    await settle();
    assert.deepEqual(browser.dots(), allDots(browser, true));
  } finally {
    browser.close();
  }
});

test("F14: a crashed focused tab hides the dot for at most the focus TTL", async () => {
  const factory = new IDBFactory();
  const store = createIndexedDbFaviconStore(factory);
  let clock = 1_000_000;
  const now = () => clock;
  await store.setFocus("crashed", clock); // a focused tab that never removes its record
  const coordinator = createWebFaviconCoordinator({ store, tabId: "me", now });
  try {
    assert.equal((await coordinator.read()).otherTabFocused, true);
    clock += WEB_FAVICON_FOCUS_TTL_MS - 1;
    assert.equal((await coordinator.read()).otherTabFocused, true);
    clock += 2;
    assert.equal((await coordinator.read()).otherTabFocused, false, "expired after the TTL");
    assert.deepEqual(await store.readFocusedTabs("me", clock, WEB_FAVICON_FOCUS_TTL_MS), [], "and pruned");
  } finally {
    coordinator.close();
  }
});

test("F14: seen only rises; a tab learns another tab's focus through IndexedDB and the channel", async () => {
  const factory = new IDBFactory();
  const one = createWebFaviconCoordinator({ store: createIndexedDbFaviconStore(factory), tabId: "one" });
  const two = createWebFaviconCoordinator({ store: createIndexedDbFaviconStore(factory), tabId: "two" });
  try {
    let prompted = 0;
    two.subscribe(() => {
      prompted += 1;
    });
    await one.setFocused(true);
    await settle();
    assert(prompted >= 1, "the channel prompts the other tab");
    assert.equal((await two.read()).otherTabFocused, true);
    await one.markSeen([{ session_id: "x", stream_seq: 7 }]);
    await two.markSeen([{ session_id: "x", stream_seq: 3 }]);
    assert.equal((await two.read()).seen.get("x"), 7, "never lowered");
    await one.setFocused(false);
    assert.equal((await two.read()).otherTabFocused, false);
  } finally {
    one.close();
    two.close();
  }
});

test("F14 wiring: every Oysterun page uses the one rule; the old Chat-only scope and P246 latch are gone; no App favicon", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const chat = read("../web-chat/src/app/pages/client/ClientNonUIFeatures.tsx");
  const router = read("../web-chat/src/app/pages/Router.tsx");
  const hook = read("../web-chat/src/oysterun/OysterunUnreadFavicon.tsx");
  const shared = read("./completed-unread-favicon.mjs");
  // The single React document owns the favicon rule for every Oysterun route:
  // the Chat features once a Chat is mounted, and (R1027-OW5) one Host-page
  // owner before that, so a cold Scheduler, Mail or Preferences page shows it.
  assert.match(chat, /useOysterunUnreadFavicon\(\);/);
  assert.equal((router.match(/<OysterunHostPageNotifications \/>/g) || []).length, 1);
  assert.equal((router.match(/<OysterunUnreadFavicon \/>/g) || []).length, 1);
  assert.match(router, /if \(!retainedSession\)\s*return \([^]*?<OysterunUnreadFavicon \/>/);
  assert.match(hook, /if \(isOysterunCapacitorIOSRuntime\(\)\) return undefined;[^]*createWebFaviconCoordinator\(\)/);
  // A browser without IndexedDB keeps the page working and the dot off, with a warning.
  assert.match(hook, /webFaviconCoordinationAvailable\(\)\) \{\s*console\.warn/);
  // Removed with P246's rule: the Chat-only scope and the hold-until-focused latch.
  assert.match(hook, /createOysterunUnreadFaviconController/);
  for (const source of [chat, hook, shared]) {
    assert.doesNotMatch(source, /viewScope|clearPolicy|reconcilePendingClear|transitionCompletedUnreadFaviconPresentation|selectCompletedUnreadFavicon|CompletedSessionFaviconOnFocus/);
  }
  // The favicon never changes read state.
  assert.doesNotMatch(shared, /read-ack|read-visit|mark-unread|fetch\(/);
});
