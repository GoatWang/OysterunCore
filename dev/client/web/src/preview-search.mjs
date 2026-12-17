// Markdown preview keyword search — shared between web and phone.
//
// Phone: this file is mirrored at
//   dev/client/phone-app/OysterunPhoneApp/Resources/preview-search.js
// The two copies MUST stay byte-identical (ignoring the first banner line).
// host-service/test-host-boundary.mjs asserts the sha256 equality.
//
// API (exposed on window.previewSearch for phone WebView, and as a named
// export for web):
//   previewSearch.search(containerEl, query, { caseSensitive }) -> { matchCount, currentIndex }
//   previewSearch.navigate(containerEl, dir /* +1 | -1 */) -> { matchCount, currentIndex }
//   previewSearch.clear(containerEl) -> void
//
// Phone bridge: on every state change, if window.webkit?.messageHandlers?.previewSearch
// exists, we post { type, matchCount, currentIndex } so native SwiftUI can update
// its counter without polling.

const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT"]);
const SNAPSHOT_KEY = "__pfOriginalHTML";
const MATCH_CLASS = "pf-match";
const CURRENT_CLASS = "pf-current";

function escapeRegExp(value) {
  return value.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
}

function postNative(type, matchCount, currentIndex) {
  try {
    const h = globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.previewSearch;
    if (h && typeof h.postMessage === "function") {
      h.postMessage({ type, matchCount, currentIndex });
    }
  } catch (_) {
    // Best-effort bridge; web ignores absence of webkit.
  }
}

function ensureSnapshot(containerEl) {
  if (typeof containerEl[SNAPSHOT_KEY] === "undefined" || containerEl[SNAPSHOT_KEY] === null) {
    containerEl[SNAPSHOT_KEY] = containerEl.innerHTML;
  }
}

function restoreSnapshot(containerEl) {
  if (typeof containerEl[SNAPSHOT_KEY] === "string") {
    containerEl.innerHTML = containerEl[SNAPSHOT_KEY];
    containerEl[SNAPSHOT_KEY] = null;
  }
}

function collectTextNodes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest("[data-pf-no-search]")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const out = [];
  let node = walker.nextNode();
  while (node) {
    out.push(node);
    node = walker.nextNode();
  }
  return out;
}

function markMatchesInTextNode(textNode, regex) {
  const text = textNode.nodeValue;
  const matches = [];
  let m = regex.exec(text);
  while (m) {
    matches.push({ start: m.index, end: m.index + m[0].length });
    if (m.index === regex.lastIndex) regex.lastIndex += 1; // zero-width guard
    m = regex.exec(text);
  }
  if (matches.length === 0) return [];

  const frag = document.createDocumentFragment();
  const created = [];
  let cursor = 0;
  for (const { start, end } of matches) {
    if (start > cursor) {
      frag.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = MATCH_CLASS;
    mark.textContent = text.slice(start, end);
    frag.appendChild(mark);
    created.push(mark);
    cursor = end;
  }
  if (cursor < text.length) {
    frag.appendChild(document.createTextNode(text.slice(cursor)));
  }
  textNode.parentNode.replaceChild(frag, textNode);
  return created;
}

function currentMarks(containerEl) {
  return Array.from(containerEl.querySelectorAll(`mark.${MATCH_CLASS}`));
}

function clearCurrentHighlight(containerEl) {
  const cur = containerEl.querySelector(`mark.${CURRENT_CLASS}`);
  if (cur) cur.classList.remove(CURRENT_CLASS);
}

function setCurrent(containerEl, index) {
  clearCurrentHighlight(containerEl);
  const marks = currentMarks(containerEl);
  if (marks.length === 0) return { matchCount: 0, currentIndex: 0 };
  const normalized = ((index % marks.length) + marks.length) % marks.length;
  const el = marks[normalized];
  el.classList.add(CURRENT_CLASS);
  // Always scroll the active match into the vertical center of the viewport,
  // matching Safari / Chrome iOS Find-in-Page behavior. A previous guard that
  // skipped scrolling for "already visible" matches was too loose (edge-peek
  // counted as visible), so users pressed Next and lost track of the match.
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  return { matchCount: marks.length, currentIndex: normalized };
}

const previewSearch = {
  search(containerEl, query, opts) {
    if (!containerEl) return { matchCount: 0, currentIndex: 0 };
    const caseSensitive = !!(opts && opts.caseSensitive);
    const q = typeof query === "string" ? query : "";

    // Start from pristine DOM every time so searches are idempotent.
    ensureSnapshot(containerEl);
    if (containerEl.querySelector(`mark.${MATCH_CLASS}`)) {
      restoreSnapshot(containerEl);
      ensureSnapshot(containerEl);
    }

    if (!q) {
      postNative("search", 0, 0);
      return { matchCount: 0, currentIndex: 0 };
    }

    const flags = caseSensitive ? "g" : "gi";
    const regex = new RegExp(escapeRegExp(q), flags);
    const textNodes = collectTextNodes(containerEl);
    for (const node of textNodes) {
      regex.lastIndex = 0;
      markMatchesInTextNode(node, regex);
    }

    const result = setCurrent(containerEl, 0);
    postNative("search", result.matchCount, result.currentIndex);
    return result;
  },

  navigate(containerEl, dir) {
    if (!containerEl) return { matchCount: 0, currentIndex: 0 };
    const marks = currentMarks(containerEl);
    if (marks.length === 0) return { matchCount: 0, currentIndex: 0 };
    const cur = containerEl.querySelector(`mark.${CURRENT_CLASS}`);
    const curIdx = cur ? marks.indexOf(cur) : -1;
    const step = dir === -1 ? -1 : 1;
    const result = setCurrent(containerEl, curIdx + step);
    postNative("navigate", result.matchCount, result.currentIndex);
    return result;
  },

  clear(containerEl) {
    if (!containerEl) return;
    restoreSnapshot(containerEl);
    postNative("clear", 0, 0);
  },
};

// Expose on window for WebView consumers (phone). Web imports via ES module.
if (typeof globalThis !== "undefined") {
  globalThis.previewSearch = previewSearch;
}
