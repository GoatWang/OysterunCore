import { createRequire } from "node:module";

// Shared jsdom harness for the P401 tag picker tests (v2, v3): the template editor (Session Setup and
// the React Sessions-page Profile)
// and the Chat Profile SessionTagPicker. The Chat stand-in for the Profile rules uses the same
// identity as ProfileSurface normalizeProfileTags (NFKC, case kept; P401 v3).

const require = createRequire(
  new URL("../web-chat/package.json", import.meta.url)
);
const { JSDOM } = require("jsdom");
const esbuild = require("esbuild");
const root = new URL("../../../", import.meta.url).pathname;


// Layout for jsdom: selected tags in one row, 100 px wide, 10 px apart.
export function installLayout(w) {
  w.Element.prototype.setPointerCapture = () => {};
  w.Element.prototype.releasePointerCapture = () => {};
  w.Element.prototype.getBoundingClientRect = function rect() {
    const item = this.closest?.("[data-session-tag-item]");
    const index =
      item && !this.closest(".session-tag-drag-ghost")
        ? Number(item.dataset.sessionTagItem)
        : -1;
    const left = index >= 0 ? index * 110 : 0;
    const width = index >= 0 ? 100 : 0;
    return {
      left,
      right: left + width,
      top: 0,
      bottom: index >= 0 ? 32 : 0,
      width,
      height: index >= 0 ? 32 : 0,
      x: left,
      y: 0,
    };
  };
}

export function pointer(
  w,
  target,
  type,
  { x = 0, y = 10, pointerType = "mouse" } = {}
) {
  const event = new w.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  });
  Object.defineProperty(event, "pointerId", { value: 7 });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  target.dispatchEvent(event);
  return event;
}

// ---- Chat Profile SessionTagPicker ----------------------------------------------------------------
const chatBundle = (
  await esbuild.build({
    stdin: {
      contents: `
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { SessionTagPicker } from '${root}dev/client/web-chat/src/oysterun/surfaces/profile/SessionTagPicker.tsx';
const normalize = (tags) => { const seen = new Set(); return tags.map((tag, i) => { const t = tag.trim(); const key = t.normalize('NFKC'); if (seen.has(key)) throw new Error('Session tag ' + (i + 1) + ' duplicates an earlier tag.'); seen.add(key); return t; }); };
function Harness() {
  const [tags, setTags] = useState(window.initialTags);
  const [recent, setRecent] = useState(window.initialRecent);
  const [typed, setTyped] = useState('');
  const commitRef = useRef(null);
  window.harness = { tags: () => tags, typed: () => typed, set: (next, nextRecent) => flushSync(() => { setTags(next); if (nextRecent) setRecent(nextRecent); }), commit: () => { let out; flushSync(() => { out = commitRef.current(); }); return out; } };
  return React.createElement('div', null,
    React.createElement('div', { id: 'chat-tags' }, React.createElement(SessionTagPicker, { tags, recent, normalize, stateError: '', onChange: setTags, resetKey: 0, onTypedChange: setTyped, commitRef })),
    React.createElement('button', { id: 'outside', type: 'button' }, 'Save'));
}
window.mount = () => createRoot(document.getElementById('root')).render(React.createElement(Harness));
`,
      resolveDir: root + "dev/client/web-chat",
      loader: "jsx",
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    define: { "process.env.NODE_ENV": '"development"' },
  })
).outputFiles[0].text;

export async function chatHarness() {
  const dom = new JSDOM(`<div id="root"></div>`, {
    url: "https://synthetic.invalid/app/sessions/s/profile",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.IS_REACT_ACT_ENVIRONMENT = false;
  w.initialTags = [];
  w.initialRecent = ["Tunnel", "Review", "Beta"];
  w.eval(chatBundle);
  installLayout(w);
  w.mount();
  await new Promise((r) => setTimeout(r, 50));
  const editor = () => w.document.getElementById("chat-tags");
  return {
    dom,
    w,
    name: "Chat Profile",
    setTags: async (tags, recent = ["Tunnel", "Review", "Beta"]) => {
      w.harness.set(tags, recent);
      await new Promise((r) => setTimeout(r, 20));
    },
    tags: () => [...w.harness.tags()],
    editor,
    input: () => editor().querySelector("[data-session-tag-new]"),
    error: () => editor().querySelector('[role="alert"]')?.textContent ?? "",
    live: () => editor().querySelector(".session-tag-live")?.textContent ?? "",
    outside: () => w.document.getElementById("outside"),
    flush: () => new Promise((r) => setTimeout(r, 80)),
    commitForSave: () => w.harness.commit(),
  };
}

// React-controlled inputs need the native value setter.
export function typeInto(h, value) {
  const input = h.input();
  const setter = Object.getOwnPropertyDescriptor(
    h.w.HTMLInputElement.prototype,
    "value"
  ).set;
  setter.call(input, value);
  input.dispatchEvent(new h.w.Event("input", { bubbles: true }));
}

