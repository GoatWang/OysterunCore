const SESSION_TRIGGER = "@@";

const normalizeSearch = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase();

const isBoundary = (char) => !char || /[\s,.;:!?()[\]{}<>]/u.test(char);

function findTokenStart(text, caret) {
  let start = caret;
  while (start > 0 && !/\s/u.test(text[start - 1])) start -= 1;
  return start;
}

function findTokenEnd(text, caret) {
  let end = caret;
  while (end < text.length && !isBoundary(text[end])) end += 1;
  return end;
}

export function parseComposerAutocompleteText({ text, caret }) {
  const value = String(text ?? "");
  const cursor = Math.max(
    0,
    Math.min(Number.isInteger(caret) ? caret : value.length, value.length)
  );
  const before = value.slice(0, cursor);
  const sessionStart = before.lastIndexOf(SESSION_TRIGGER);
  if (sessionStart >= 0) {
    const nestedTrigger = before
      .slice(sessionStart + SESSION_TRIGGER.length)
      .lastIndexOf("@@");
    const triggerStart =
      nestedTrigger >= 0
        ? sessionStart + SESSION_TRIGGER.length + nestedTrigger
        : sessionStart;
    const queryStart = triggerStart + SESSION_TRIGGER.length;
    const queryBeforeCaret = value.slice(queryStart, cursor);
    if (!/[\n\r,.;:!?()[\]{}<>]/u.test(queryBeforeCaret)) {
      const replaceEnd = findTokenEnd(value, cursor);
      return {
        mode: "session",
        prefix: SESSION_TRIGGER,
        triggerStart,
        queryStart,
        caret: cursor,
        replaceEnd,
        query: value.slice(queryStart, cursor),
      };
    }
  }

  const tokenStart = findTokenStart(value, cursor);
  const token = value.slice(tokenStart, cursor);
  const prefix = token.startsWith("/")
    ? "/"
    : token.startsWith("@")
    ? "@"
    : null;
  if (!prefix) return { mode: "none", caret: cursor };
  return {
    mode: prefix === "/" ? "command" : "mention",
    prefix,
    triggerStart: tokenStart,
    queryStart: tokenStart + 1,
    caret: cursor,
    replaceEnd: findTokenEnd(value, cursor),
    query: value.slice(tokenStart + 1, cursor),
  };
}

export function filterLiveSessionCandidates(rows, query) {
  const needle = normalizeSearch(query);
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (row?.kind !== "running" || row?.running !== true) return false;
    return !needle || normalizeSearch(row.session_name).includes(needle);
  });
}

export function shouldStopSessionReferenceQuery({ status, query, candidateCount, composing }) {
  return !composing && status === "ready" && candidateCount === 0 && /\s$/u.test(query);
}

export function reconcileActiveCandidateId({
  candidates,
  activeId,
  previousIndex = 0,
}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  if (
    activeId &&
    candidates.some((candidate) => candidate.session_id === activeId)
  ) {
    return activeId;
  }
  const index = Math.max(0, Math.min(previousIndex, candidates.length - 1));
  return candidates[index]?.session_id ?? candidates[0]?.session_id ?? null;
}

export function moveActiveCandidateId({ candidates, activeId, delta }) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const currentIndex = Math.max(
    0,
    candidates.findIndex((candidate) => candidate.session_id === activeId)
  );
  const nextIndex =
    (currentIndex + delta + candidates.length) % candidates.length;
  return candidates[nextIndex]?.session_id ?? null;
}

export function autocompleteKeyDecision({
  key,
  open,
  composing,
  candidateAvailable,
}) {
  if (!open || composing) return "pass";
  if (key === "ArrowDown") return "next";
  if (key === "ArrowUp") return "previous";
  if (key === "Escape") return "close";
  if (key === "Enter" || key === "Tab")
    return candidateAvailable ? "accept" : "consume";
  return "pass";
}

export function getSessionReferenceInsertion(sessionName) {
  return `${SESSION_TRIGGER}${String(sessionName ?? "")}`;
}

export function getCommittedSessionReferenceInsertion(sessionName) {
  return `${getSessionReferenceInsertion(sessionName)} `;
}
