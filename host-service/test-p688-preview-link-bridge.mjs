import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  PREVIEW_LINK_BRIDGE_MESSAGE,
  PREVIEW_LINK_BRIDGE_SCRIPT,
  readPreviewLinkBridgeTarget,
  shouldAddPreviewLinkBridge,
} from "./preview-link-bridge.mjs";

// P688: the click bridge appended to an HTML file preview hands a clicked
// same-Host /app/ or /sites/ link, or a link to another origin, to the Oysterun
// page; same-document #sections, other files of the Host and non-http links
// keep the browser default.

const DOC = "https://host.example/dev/fs/k/links.html?oysterun_preview=links";
const plain = { button: 0 };

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
};

check("readPreviewLinkBridgeTarget hands App pages, websites and other origins to the page", () => {
  for (const href of [
    "https://host.example/app/scheduler",
    "https://host.example/app/sessions/b/explorer?path=docs",
    "https://host.example/sites/agents/page.html#sec2",
    "https://example.com/x",
    "https://other.example/app/scheduler",
  ]) {
    assert.deepEqual(readPreviewLinkBridgeTarget(href, DOC, plain), { href, newTab: false }, href);
  }
  for (const click of [{ button: 1 }, { button: 0, metaKey: true }, { button: 0, ctrlKey: true }, { button: 0, shiftKey: true }, { button: 0, altKey: true }]) {
    assert.deepEqual(readPreviewLinkBridgeTarget("https://host.example/app/mail", DOC, click), {
      href: "https://host.example/app/mail",
      newTab: true,
    });
  }
});

check("readPreviewLinkBridgeTarget keeps the default for other links", () => {
  for (const href of [
    `${DOC}#sec2`,
    "https://host.example/dev/fs/k/other.html",
    "https://host.example/health",
    "mailto:a@b.c",
    "javascript:alert(1)",
    "not a url",
  ]) {
    assert.equal(readPreviewLinkBridgeTarget(href, DOC, plain), null, href);
  }
});

check("shouldAddPreviewLinkBridge needs the exact parameter and an HTML file", () => {
  const p = (q) => new URLSearchParams(q);
  assert.equal(shouldAddPreviewLinkBridge(p("oysterun_preview=links"), "text/html; charset=utf-8"), true);
  assert.equal(shouldAddPreviewLinkBridge(p("oysterun_preview=links"), "TEXT/HTML"), true);
  assert.equal(shouldAddPreviewLinkBridge(p(""), "text/html; charset=utf-8"), false);
  assert.equal(shouldAddPreviewLinkBridge(p("oysterun_preview=1"), "text/html"), false);
  assert.equal(shouldAddPreviewLinkBridge(p("oysterun_preview=links"), "text/css"), false);
  assert.equal(shouldAddPreviewLinkBridge(p("oysterun_preview=links"), "application/xhtml+xml"), false);
  assert.equal(shouldAddPreviewLinkBridge(p("oysterun_preview=links"), undefined), false);
});

// Run the appended script against a minimal document.
function loadBridge() {
  const listeners = {};
  const posted = [];
  const context = {
    URL,
    document: {
      URL: DOC,
      addEventListener: (type, fn, capture) => {
        assert.equal(capture, true, "the bridge listens in the capture phase");
        listeners[type] = fn;
      },
    },
    // JSON copy: objects made inside the vm context have another prototype.
    parent: { postMessage: (data, origin) => posted.push(JSON.parse(JSON.stringify({ data, origin }))) },
  };
  const source = PREVIEW_LINK_BRIDGE_SCRIPT.replace(/^<script>/, "").replace(/<\/script>$/, "");
  vm.runInNewContext(source, context);
  const fire = (type, href, init = {}) => {
    let prevented = false;
    const anchor = href === null ? null : { href };
    listeners[type]({
      type,
      button: 0,
      defaultPrevented: false,
      ...init,
      target: { closest: (selector) => (selector === "a[href]" ? anchor : null) },
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };
  return { posted, fire };
}

check("the script is one <script> element appended as is", () => {
  assert.match(PREVIEW_LINK_BRIDGE_SCRIPT, /^<script>[^]*<\/script>$/);
  assert.equal(PREVIEW_LINK_BRIDGE_SCRIPT.indexOf("</script>"), PREVIEW_LINK_BRIDGE_SCRIPT.length - "</script>".length);
});

check("the bridge posts a clicked App page and stops the frame navigation", () => {
  const { posted, fire } = loadBridge();
  assert.equal(fire("click", "https://host.example/app/scheduler"), true);
  assert.deepEqual(posted, [
    { data: { type: PREVIEW_LINK_BRIDGE_MESSAGE, href: "https://host.example/app/scheduler", newTab: false }, origin: "*" },
  ]);
});

check("the bridge reports modifier and middle clicks as a new tab", () => {
  const { posted, fire } = loadBridge();
  assert.equal(fire("click", "https://host.example/sites/agents/", { metaKey: true }), true);
  assert.equal(fire("auxclick", "https://host.example/app/mail", { button: 1 }), true);
  assert.deepEqual(
    posted.map((p) => [p.data.href, p.data.newTab]),
    [
      ["https://host.example/sites/agents/", true],
      ["https://host.example/app/mail", true],
    ]
  );
});

check("the bridge leaves other clicks to the browser", () => {
  const { posted, fire } = loadBridge();
  assert.equal(fire("click", `${DOC}#sec2`), false);
  assert.equal(fire("click", "https://host.example/dev/fs/k/other.html"), false);
  assert.equal(fire("click", null), false, "not on a link");
  assert.equal(fire("click", "https://host.example/app/scheduler", { defaultPrevented: true }), false, "handled by the page");
  assert.equal(fire("auxclick", "https://host.example/app/scheduler", { button: 2 }), false, "right click");
  assert.deepEqual(posted, []);
});

console.log(`# pass ${passed}`);
