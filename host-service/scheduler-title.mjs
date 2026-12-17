// P607 (Owner 2026-11-19 "I take all ur suggestions"): every Scheduler has a title of at most 80
// characters. A schedule saved before titles existed shows a stand-in from the first line of its
// prompt (first 8 words, or first 24 characters of CJK text); the stand-in is shown, never saved.

export const SCHEDULER_TITLE_MAX_LENGTH = 80;
const STAND_IN_WORD_COUNT = 8;
const STAND_IN_CJK_CHARACTER_COUNT = 24;
const CJK_PATTERN = /[぀-ヿ㐀-鿿가-힯豈-﫿]/u;

// Returns the trimmed title, or null when the input carries none. Throws when it is too long.
export function normalizeSchedulerTitle(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error("Scheduler title must be text");
  }
  const title = value.replace(/\s+/g, " ").trim();
  if (!title) return null;
  if ([...title].length > SCHEDULER_TITLE_MAX_LENGTH) {
    throw new Error(
      `Scheduler title must be at most ${SCHEDULER_TITLE_MAX_LENGTH} characters`
    );
  }
  return title;
}

export function buildSchedulerStandInTitle(promptText) {
  const firstLine = String(promptText || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || "";
  if (!firstLine) return "";
  const characters = [...firstLine];
  if (CJK_PATTERN.test(firstLine)) {
    return characters.length > STAND_IN_CJK_CHARACTER_COUNT
      ? `${characters.slice(0, STAND_IN_CJK_CHARACTER_COUNT).join("")}…`
      : firstLine;
  }
  const words = firstLine.split(/\s+/);
  return words.length > STAND_IN_WORD_COUNT
    ? `${words.slice(0, STAND_IN_WORD_COUNT).join(" ")}…`
    : firstLine;
}

export function resolveSchedulerDisplayTitle({ title, promptText }) {
  return normalizeSchedulerTitle(title) || buildSchedulerStandInTitle(promptText);
}
