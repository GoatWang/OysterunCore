// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY, readDesktopChatSidebarPreference, subscribeDesktopChatSidebarPreference, writeDesktopChatSidebarPreference } from "../dev/client/connectivity/desktop-chat-sidebar-preference.mjs";

class StorageWindow extends EventTarget {
  constructor(initial = new Map()) {
    super();
    this.values = initial;
    this.localStorage = { getItem: (key) => this.values.get(key) ?? null, setItem: (key, value) => this.values.set(key, value) };
  }
  dispatchStorage(key) {
    const event = new Event("storage");
    Object.defineProperty(event, "key", { value: key });
    this.dispatchEvent(event);
  }
}

test("missing, malformed, inaccessible and obsolete values default expanded", () => {
  assert.equal(readDesktopChatSidebarPreference(new StorageWindow()), true);
  assert.equal(readDesktopChatSidebarPreference(new StorageWindow(new Map([[DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY, "bad"]]))), true);
  assert.equal(readDesktopChatSidebarPreference(new StorageWindow(new Map([["oysterun.desktop_chat_sidebar_expanded.v0", "false"]]))), true);
  assert.equal(readDesktopChatSidebarPreference({ get localStorage() { throw new Error("blocked"); } }), true);
});

test("one Host-origin key stores only the deliberate desktop boolean", () => {
  const target = new StorageWindow();
  assert.equal(writeDesktopChatSidebarPreference(false, target), true);
  assert.equal(readDesktopChatSidebarPreference(target), false);
  assert.equal(writeDesktopChatSidebarPreference(true, target), true);
  assert.equal(readDesktopChatSidebarPreference(target), true);
  assert.equal(writeDesktopChatSidebarPreference(false, { localStorage: { setItem() { throw new Error("quota"); } } }), false);
});

test("same-origin storage updates reconcile and unsubscribe", () => {
  const target = new StorageWindow();
  const observed = [];
  const unsubscribe = subscribeDesktopChatSidebarPreference((value) => observed.push(value), target);
  for (const value of ["false", "true", "corrupt"]) {
    target.values.set(DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY, value);
    target.dispatchStorage(DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY);
  }
  unsubscribe();
  target.values.set(DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY, "false");
  target.dispatchStorage(DESKTOP_CHAT_SIDEBAR_PREFERENCE_KEY);
  assert.deepEqual(observed, [false, true, true]);
});
