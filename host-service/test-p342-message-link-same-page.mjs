// P342: a Chat message link on this Host (page origin or its Managed URL; same or another Session) opens in
// the same page through router navigation, like Search Open. External URLs, other-Host links, same-Host
// non-message URLs and Cmd/Ctrl/Shift/Alt/middle-button activations keep their existing behaviour. The
// anchors below have the shapes the Chat renders (Beta a9d9a6d74, test3281): a plain-text URL is a linkify
// anchor with target=_blank and no Oysterun link kind; a same-origin Markdown link is an internal_app_route
// anchor with a relative href; an other-origin Markdown link is a target=_blank anchor.
// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(new URL("../dev/client/web-chat/package.json", import.meta.url));
const { JSDOM } = require("jsdom");
const {
  activateOysterunSameHostMessageLink,
  loadOysterunKnownHostOrigins,
  getOysterunKnownHostOrigins,
  parseOysterunSameHostMessageLink,
} = await import("../dev/client/web-chat/src/oysterun/OysterunMessageLink.js");

const MANAGED = "https://h-p342host.tunnel.oysterun.com";
const DIRECT = "http://127.0.0.1:18328";
const OTHER_HOST = "https://h-otherhost.tunnel.oysterun.com";
const A = "afbd265c-56fc-4184-9598-7b54c3ef5dec";
const B = "2c0f8236-936b-464d-a96a-96622be12c82";
const EVT = "$routec_d9b64d533f665ec3de48fdd767367c6e67c923e9";
const link = (origin, session, event = EVT) =>
  `${origin}/app/sessions/${session}/chat?focus_event_id=${encodeURIComponent(event)}`;
const expectedPath = (session, event = EVT) =>
  `/app/sessions/${session}/chat?${new URLSearchParams({ focus_event_id: event })}`;

test("P342 same-Host message links are recognised on the page origin and the Managed URL", () => {
  for (const [currentOrigin, href] of [
    [MANAGED, link(MANAGED, A)],
    [MANAGED, `/app/sessions/${A}/chat?focus_event_id=${encodeURIComponent(EVT)}`],
    [DIRECT, link(DIRECT, B)],
    [DIRECT, link(MANAGED, B)],
  ]) {
    const parsed = parseOysterunSameHostMessageLink(href, { currentOrigin, hostOrigins: [MANAGED] });
    assert.ok(parsed, href);
    assert.equal(parsed.eventId, EVT);
    assert.equal(parsed.path, expectedPath(parsed.sessionId));
  }
});

test("P342 other links keep their existing behaviour", () => {
  const options = { currentOrigin: MANAGED, hostOrigins: [MANAGED] };
  for (const href of [
    "https://example.com/p342-external-check",
    link(OTHER_HOST, A),
    `${MANAGED}/app/sessions/${A}/chat`,
    `${MANAGED}/app/sessions/${A}/chat?focus_event_id=`,
    `${MANAGED}/app/sessions/${A}/explorer?path=%2Froot`,
    `${MANAGED}/app/mail/mail_1`,
    `${MANAGED}/sites/demo/`,
    "mailto:owner@example.com",
    "",
  ]) {
    assert.equal(parseOysterunSameHostMessageLink(href, options), undefined, href);
  }
  // The Managed URL counts only when the Host reported it.
  assert.equal(parseOysterunSameHostMessageLink(link(MANAGED, A), { currentOrigin: DIRECT }), undefined);
});

function timeline() {
  const dom = new JSDOM(`<!doctype html><div id="timeline">
    <p>P342 links plain:
      <a id="plain-a" href="${link(MANAGED, A)}" target="_blank" rel="noreferrer noopener">${link(MANAGED, A)}</a>
      <a id="plain-b" href="${link(MANAGED, B)}" target="_blank" rel="noreferrer noopener">${link(MANAGED, B)}</a>
      <a id="plain-external" href="https://example.com/p342-external-check" target="_blank">ext</a>
      <a id="plain-other-host" href="${link(OTHER_HOST, A)}" target="_blank">other</a></p>
    <p>P342 links markdown:
      <a id="md-a" href="/app/sessions/${A}/chat?focus_event_id=${encodeURIComponent(EVT)}"
         data-oysterun-inline-link-kind="internal_app_route" data-oysterun-inline-link-source="rendered_anchor"
         data-oysterun-inline-link-target="/app/sessions/${A}/chat?focus_event_id=${encodeURIComponent(EVT)}"><span>link one A</span></a>
      <a id="md-b" href="/app/sessions/${B}/chat?focus_event_id=${encodeURIComponent(EVT)}"
         data-oysterun-inline-link-kind="internal_app_route" data-oysterun-inline-link-source="rendered_anchor"
         data-oysterun-inline-link-target="/app/sessions/${B}/chat?focus_event_id=${encodeURIComponent(EVT)}">link two B</a>
      <a id="md-external" href="https://example.com/p342-external-check" target="_blank">link three external</a></p>
  </div><a id="outside" href="${link(MANAGED, A)}">outside the timeline</a>`, { url: `${MANAGED}/app/sessions/${A}/chat` });
  const doc = dom.window.document;
  const container = doc.getElementById("timeline");
  const navigations = [];
  const activate = (id, init = {}, options = {}) => {
    const event = {
      target: doc.getElementById(id).querySelector("span") || doc.getElementById(id),
      button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, detail: 1,
      prevented: false, stopped: false,
      preventDefault() { this.prevented = true; },
      stopPropagation() { this.stopped = true; },
      ...init,
    };
    const handled = activateOysterunSameHostMessageLink(event, container, {
      navigate: (path) => navigations.push(path),
      currentOrigin: MANAGED,
      hostOrigins: [MANAGED],
      ...options,
    });
    return { handled, prevented: event.prevented, stopped: event.stopped };
  };
  return { activate, navigations };
}

test("P342 a plain click on (1) and (2), plain URL or Markdown, navigates in this page", () => {
  const t = timeline();
  for (const [id, session] of [["plain-a", A], ["plain-b", B], ["md-a", A], ["md-b", B]]) {
    const before = t.navigations.length;
    assert.deepEqual(t.activate(id), { handled: true, prevented: true, stopped: true }, id);
    assert.deepEqual(t.navigations.slice(before), [expectedPath(session)], id);
  }
});

test("P342 Enter activation (click with detail 0) behaves like a click", () => {
  const t = timeline();
  assert.equal(t.activate("plain-b", { detail: 0 }).handled, true);
  assert.deepEqual(t.navigations, [expectedPath(B)]);
});

test("P418 a handled same-Host link can close its source before navigation", () => {
  const t = timeline();
  const order = [];
  assert.equal(t.activate("md-a", {}, {
    onActivate: () => order.push("close"),
    navigate: () => order.push("navigate"),
  }).handled, true);
  assert.deepEqual(order, ["close", "navigate"]);
  assert.deepEqual(t.navigations, []);
});

test("P342 (3) external and (4) other-Host links, and links outside the timeline, are not handled", () => {
  const t = timeline();
  for (const id of ["plain-external", "plain-other-host", "md-external", "outside"]) {
    assert.deepEqual(t.activate(id), { handled: false, prevented: false, stopped: false }, id);
  }
  assert.deepEqual(t.navigations, []);
});

test("P342 Cmd/Ctrl/Shift/Alt and middle-button activations keep the new-tab behaviour", () => {
  const t = timeline();
  for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    assert.equal(t.activate("plain-a", init).handled, false, JSON.stringify(init));
    assert.equal(t.activate("md-a", init).handled, false, JSON.stringify(init));
  }
  assert.deepEqual(t.navigations, []);
});

// P671: /health host_origins lists every address of this Host.
test("P342 the Host's addresses are read once from /health", async () => {
  let calls = 0;
  const origins = await loadOysterunKnownHostOrigins(async (path) => {
    calls += 1;
    assert.equal(path, "/health");
    return { ok: true, json: async () => ({ tunnel: { publicUrl: MANAGED }, host_origins: [MANAGED] }) };
  });
  assert.deepEqual([...origins], [MANAGED]);
  await loadOysterunKnownHostOrigins(async () => { calls += 1; throw new Error("not again"); });
  assert.equal(calls, 1);
  assert.deepEqual([...getOysterunKnownHostOrigins()], [MANAGED]);
});

test("P342 Chat and pinned messages share the handler that checks same-Host links first", () => {
  const source = readFileSync(new URL("../dev/client/web-chat/src/oysterun/useOysterunInlineLinkHandlers.ts", import.meta.url), "utf8");
  const timeline = readFileSync(new URL("../dev/client/web-chat/src/app/features/room/RoomTimeline.tsx", import.meta.url), "utf8");
  const pins = readFileSync(new URL("../dev/client/web-chat/src/app/features/room/room-pin-menu/RoomPinMenu.tsx", import.meta.url), "utf8");
  const start = source.indexOf("const onClick:");
  const body = source.slice(start, source.indexOf("const onKeyDown:", start));
  const messageLinkAt = body.indexOf("activateOysterunSameHostMessageLink(evt, evt.currentTarget");
  assert.ok(messageLinkAt > 0, "message-link check present");
  assert.ok(messageLinkAt < body.indexOf("OYSTERUN_ROUTE_C_INLINE_LINK_SELECTOR"), "it runs before the link-kind routing");
  assert.match(body, /hostOrigins: getOysterunKnownHostOrigins\(\)/);
  assert.match(source, /void loadOysterunKnownHostOrigins\(\);/);
  assert.match(timeline, /useOysterunInlineLinkHandlers\(\)/);
  assert.match(pins, /useOysterunInlineLinkHandlers\(\{[\s\S]*onSameHostMessageLinkActivate: requestClose/);
  assert.match(timeline, /onClick=\{oysterunInlineLinkHandlers\.onClick\}/);
  assert.match(pins, /onClick=\{oysterunInlineLinkHandlers\.onClick\}/);
});
