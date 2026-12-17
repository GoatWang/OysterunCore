// P403 E / P289: clicking a Session Chat notification while any /app page is
// open switches Session in that document (the Session transition when retained)
// instead of navigating the document, for both service workers: the web-chat
// worker (Chat page banners) and the Host-page worker (Sessions list,
// Preferences, ... banners). Other targets keep their navigation. The real
// worker scripts run in a VM with fake window clients.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "dev/client/web-chat/package.json"));
const esbuild = require("esbuild");

const results = [];
const check = (name, condition, detail) => {
  results.push({ name, ok: Boolean(condition) });
  console.log(`${condition ? "ok" : "not ok"} - ${name}${condition ? "" : ` ${JSON.stringify(detail)}`}`);
};
const ORIGIN = "https://host.example";

function loadWorker(source) {
  const listeners = {};
  const clientsList = [];
  const self = {
    location: new URL(`${ORIGIN}/app/sw.js`),
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    skipWaiting: () => undefined,
    clients: {
      claim: async () => undefined,
      matchAll: async () => clientsList,
      openWindow: async (url) => {
        clientsList.opened = url;
        return null;
      }
    },
    registration: {}
  };
  vm.runInNewContext(source, {
    self,
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    Array,
    JSON,
    Object
  });
  return { listeners, clientsList };
}

function makeClient(path) {
  const client = {
    url: `${ORIGIN}${path}`,
    posted: [],
    navigated: [],
    focused: false,
    postMessage(message) {
      this.posted.push(message);
    },
    async navigate(url) {
      this.navigated.push(url);
      return this;
    },
    async focus() {
      this.focused = true;
      return this;
    }
  };
  return client;
}

async function click(worker, clientPath, data) {
  const client = makeClient(clientPath);
  worker.clientsList.length = 0;
  worker.clientsList.push(client);
  let pending;
  worker.listeners.notificationclick({
    notification: { data, close: () => undefined },
    waitUntil: (promise) => {
      pending = promise;
    }
  });
  await pending;
  return {
    opened: client.posted.filter((message) => message.type === "oysterunNotificationOpen"),
    navigated: client.navigated,
    focused: client.focused
  };
}

async function clickWithNoClient(worker, data) {
  worker.clientsList.length = 0;
  worker.clientsList.opened = undefined;
  let pending;
  worker.listeners.notificationclick({
    notification: { data, close: () => undefined },
    waitUntil: (promise) => {
      pending = promise;
    }
  });
  await pending;
  return worker.clientsList.opened;
}

const webChatWorker = (
  await esbuild.build({
    entryPoints: [join(root, "dev/client/web-chat/src/sw.ts")],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    logLevel: "silent"
  })
).outputFiles[0].text;
const workers = {
  "web-chat worker": loadWorker(webChatWorker),
  "Host-page worker": loadWorker(readFileSync(join(root, "dev/client/web/notification-sw.js"), "utf8"))
};

for (const [name, worker] of Object.entries(workers)) {
  const other = await click(worker, "/app/sessions/A/chat", {
    url: "/app/sessions/B/chat",
    session_id: "B",
    focus_event_id: "$b"
  });
  check(`${name}: Chat A open, B's banner -> in-page open of B, no document navigation, focused`, other.navigated.length === 0 && other.opened.length === 1 && other.opened[0].session_id === "B" && other.opened[0].focus_event_id === "$b" && other.focused, other);
  const own = await click(worker, "/app/sessions/A/chat", {
    url: "/app/sessions/A/chat",
    session_id: "A",
    focus_event_id: "$a"
  });
  check(`${name}: Chat A open, A's banner -> in-page (scroll to the message), no navigation`, own.navigated.length === 0 && own.opened.length === 1 && own.opened[0].session_id === "A" && own.opened[0].focus_event_id === "$a", own);
  for (const sourcePath of ["/app/sessions", "/app/scheduler", "/app/explorer", "/app/web", "/app/mail"]) {
    const fromHost = await click(worker, sourcePath, {
      url: "/app/sessions/B/chat",
      session_id: "B"
    });
    check(`${name}: ${sourcePath} open -> posts B's Chat route without document navigation`, fromHost.navigated.length === 0 && fromHost.opened.length === 1 && fromHost.opened[0].session_id === "B" && fromHost.focused, fromHost);
  }
  const mail = await click(worker, "/app/sessions/A/chat", {
    url: "/app/mail/m1"
  });
  check(`${name}: Chat A open, Mail banner -> navigates to the Mail item (unchanged)`, mail.opened.length === 0 && same(mail.navigated, [`${ORIGIN}/app/mail/m1`]), mail);
  const cold = await clickWithNoClient(worker, {
    url: "/app/sessions/B/chat",
    session_id: "B"
  });
  check(`${name}: no live window -> cold openWindow path stays unchanged`, cold === `${ORIGIN}/app/sessions/B/chat`, cold);
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const failed = results.filter((result) => !result.ok);
console.log(`# pass ${results.length - failed.length}`);
console.log(`# fail ${failed.length}`);
if (failed.length) process.exit(1);
