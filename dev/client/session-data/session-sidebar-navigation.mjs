// P459: the Chat sidebar's keyboard rules, by what is visible in the list.
// An item is { key, type: "blockHeader" | "tile" | "group" | "session",
// groupKey, expanded, stoppedGroup, stopped, row, column }. A decision is one
// of { focus }, { activate }, { toggle }, { blur } or { expandStopped: true }.
// P421: the OYSTERUN block comes first: its header, then its tiles in rows of
// three while it is open. The arrows move between the tiles; Up from the
// first list row enters the block's last row, Down from it returns.

export const SESSION_SIDEBAR_STOPPED_GROUP_KEY = "group:stopped";

function isSession(item) {
  return item.type === "session";
}

function isGroup(item) {
  return item.type === "group";
}

function firstHeader(items) {
  return items.find(isGroup);
}

function lastHeader(items) {
  return [...items].reverse().find(isGroup);
}

function isBlockItem(item) {
  return item.type === "blockHeader" || item.type === "tile";
}

function tileAt(items, row, column) {
  return items.find((item) => item.type === "tile" && item.row === row && item.column === column);
}

function blockDecision(items, item, key) {
  const tiles = items.filter((entry) => entry.type === "tile");
  const header = items.find((entry) => entry.type === "blockHeader");
  const firstListItem = items.find((entry) => !isBlockItem(entry));
  const lastRow = Math.max(-1, ...tiles.map((tile) => tile.row));
  if (item.type === "blockHeader") {
    switch (key) {
      case "ArrowUp":
        return { focus: item.key };
      case "ArrowDown":
        return { focus: (tiles[0] ?? firstListItem ?? item).key };
      case "Enter":
      case " ":
        return { toggle: item.key };
      case "ArrowRight":
        return item.expanded ? { focus: (tiles[0] ?? item).key } : { toggle: item.key };
      case "ArrowLeft":
        return item.expanded ? { toggle: item.key } : { focus: item.key };
      case "Escape":
        return { blur: true };
      default:
        return null;
    }
  }
  switch (key) {
    case "ArrowUp":
      return { focus: (tileAt(items, item.row - 1, item.column) ?? header ?? item).key };
    case "ArrowDown":
      if (item.row < lastRow) {
        const below =
          tileAt(items, item.row + 1, item.column) ??
          tiles.filter((tile) => tile.row === item.row + 1).pop();
        return { focus: (below ?? item).key };
      }
      return { focus: (firstListItem ?? item).key };
    case "ArrowLeft":
      return { focus: (tileAt(items, item.row, item.column - 1) ?? item).key };
    case "ArrowRight":
      return { focus: (tileAt(items, item.row, item.column + 1) ?? item).key };
    case "Enter":
    case " ":
      return { activate: item.key };
    case "Escape":
      return { blur: true };
    default:
      return null;
  }
}

// Cmd+Up: the first Session of the first open group; never opens one.
function jumpUp(items) {
  return { focus: (items.find(isSession) ?? firstHeader(items))?.key };
}

// Cmd+Down goes by position: first to the last running Session, then to the
// bottom of Stopped, opening it when it is closed.
function jumpDown(items, index) {
  const stoppedGroup = items.find((item) => item.stoppedGroup);
  const running = items.filter((item) => isSession(item) && !item.stopped);
  const lastRunning = running[running.length - 1];
  const lastRunningIndex = lastRunning ? items.indexOf(lastRunning) : -1;
  if (lastRunning && index < lastRunningIndex) return { focus: lastRunning.key };
  if (stoppedGroup) {
    if (!stoppedGroup.expanded) return { expandStopped: true };
    const last = items.filter((item) => item.stopped).pop();
    return { focus: (last ?? stoppedGroup).key };
  }
  return { focus: (lastRunning ?? lastHeader(items))?.key };
}

export function sessionSidebarKeyDecision({ items, focusedKey, key, meta = false }) {
  const index = items.findIndex((item) => item.key === focusedKey);
  if (index < 0) return null;
  const item = items[index];
  if (meta) {
    if (key === "ArrowUp") return jumpUp(items);
    if (key === "ArrowDown") return jumpDown(items, index);
    return null;
  }
  if (isBlockItem(item)) return blockDecision(items, item, key);
  switch (key) {
    case "ArrowUp": {
      const previous = items[index - 1];
      if (previous?.type === "tile") {
        const lastRow = previous.row;
        return { focus: (tileAt(items, lastRow, 0) ?? previous).key };
      }
      return previous ? { focus: previous.key } : { focus: item.key };
    }
    case "ArrowDown":
      return index < items.length - 1 ? { focus: items[index + 1].key } : { focus: item.key };
    case "Enter":
    case " ":
      return isGroup(item) ? { toggle: item.key } : { activate: item.key };
    case "ArrowRight":
      if (!isGroup(item)) return { focus: item.key };
      if (!item.expanded) return { toggle: item.key };
      return { focus: (items[index + 1]?.groupKey === item.key ? items[index + 1] : item).key };
    case "ArrowLeft":
      if (isGroup(item)) return item.expanded ? { toggle: item.key } : { focus: item.key };
      return { focus: item.groupKey ?? item.key };
    case "Escape":
      return { blur: true };
    default:
      return null;
  }
}

// Cmd+Shift+E: the current Session, or the header it is folded under.
export function sessionSidebarEntryKey({ items, currentKey, currentGroupKey }) {
  if (currentKey && items.some((item) => item.key === currentKey)) return currentKey;
  if (currentGroupKey && items.some((item) => item.key === currentGroupKey)) return currentGroupKey;
  return items.find((item) => !isBlockItem(item))?.key ?? items[0]?.key ?? null;
}

// Where focus goes when the focused item left the list.
export function sessionSidebarFocusAfterChange({ previousItems, items, focusedKey }) {
  if (items.some((item) => item.key === focusedKey)) return focusedKey;
  const index = previousItems.findIndex((item) => item.key === focusedKey);
  if (index < 0) return null;
  const { groupKey } = previousItems[index];
  const group = items.find((item) => item.key === groupKey);
  if (group && !group.expanded) return group.key;
  const present = (item) => items.some((next) => next.key === item.key);
  const next = previousItems.slice(index + 1).find(present);
  const previous = previousItems.slice(0, index).reverse().find(present);
  return (next ?? previous)?.key ?? null;
}

// P528: only keyboard focus holds the order (P459). A mouse or touch on a row
// also focuses it, but the list keeps sorting by latest activity. The drawer
// marks a focus that follows a pointer press inside it; every other focus (Tab,
// arrows, Cmd+Shift+E, which browsers do not mark :focus-visible) holds.
export function sessionSidebarFocusHoldsOrder({ fromPointer }) {
  return fromPointer !== true;
}

// P546: the keyboard shortcut can arrive before React's drawer key handler,
// so it explicitly overrides a preceding pointer press before moving focus.
export function createSessionSidebarFocusOrigin(windowMs = 1000) {
  let pointerAt = 0;
  let fromPointer = false;
  return {
    pointer(now = Date.now()) {
      pointerAt = now;
    },
    keyboard() {
      pointerAt = 0;
      fromPointer = false;
    },
    consume(now = Date.now()) {
      fromPointer = pointerAt > 0 && now - pointerAt < windowMs;
      pointerAt = 0;
      return fromPointer;
    },
    current() {
      return fromPointer;
    },
  };
}

// While focus is in the list its order holds: rows keep their place, and new
// rows wait at the bottom of their group.
export function holdSessionSidebarOrder(rows, order, idOf = (row) => row.session_id) {
  if (!order) return rows;
  const position = new Map(order.map((id, index) => [id, index]));
  const rank = (row) => position.get(idOf(row)) ?? Number.MAX_SAFE_INTEGER;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index)
    .map(({ row }) => row);
}
