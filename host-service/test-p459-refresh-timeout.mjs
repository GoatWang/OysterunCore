import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const source = (path) => readFileSync(resolve(root, path), "utf8");

// P421: the Session sidebar is the only Session list (the Sessions page is gone).
test("a background Session refresh failure keeps rendered rows without a toast", () => {
  const sidebar = source("dev/client/web-chat/src/oysterun/OysterunSessionSwitcher.tsx");
  assert.doesNotMatch(sidebar, /setProjection\(undefined\)/);
  assert.match(sidebar, /\{!projection && collectionDetail\}/);
  assert.doesNotMatch(sidebar, /showOysterunShellNotice/);
});

test("the five-second Session timeout carries the one connection-check reason", () => {
  const hostClient = source("dev/client/web-chat/src/oysterun/OysterunHostClient.ts");
  const connectivity = source("dev/client/connectivity/managed-host-browser.mjs");
  assert.match(hostClient, /code: 'session_data_refresh_timeout'/);
  assert.match(
    connectivity,
    /isSessionDataTimeout\(request\.signal\)[\s\S]*?confirmSelectedWebRtcPath\("session_data_timeout"\)/
  );
  assert.match(
    connectivity,
    /result = await waitWithAbort\(this\.logicalConnection\.request\(requestPayload,[\s\S]*?\), request\.signal\);/
  );
});
