// P398: Message Search state helpers (filters, labels, expanded groups).
// Kept free of imports so they can be tested directly.

export type SearchGroupLabelInput = {
  running: boolean;
  stopped_at_ms?: number | null;
  last_active_at_ms?: number | null;
};

export const SEARCH_DATE_OPTIONS = [
  ['', 'Any time'],
  ['today', 'Today'],
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['12m', 'Last 12 months'],
] as const;
export const SEARCH_SENDER_OPTIONS = [
  ['', 'Anyone'],
  ['me', 'Only my messages'],
  ['agent', 'Only agent replies'],
] as const;
export const SEARCH_PROVIDER_OPTIONS = [
  ['', 'All providers'],
  ['claude', 'Claude'],
  ['codex', 'Codex'],
  ['xai', 'Grok'],
  ['agy', 'Antigravity'],
  ['opencode', 'OpenCode'],
] as const;

/** Start of the date filter in this device's time zone; null for Any time. */
export function searchSinceMs(date: string, now = new Date()): number | null {
  if (!date) return null;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (date === 'today') return start.getTime();
  if (date === '7d') return start.getTime() - 6 * 86_400_000;
  if (date === '30d') return start.getTime() - 29 * 86_400_000;
  if (date === '12m') {
    start.setFullYear(start.getFullYear() - 1);
    return start.getTime();
  }
  throw new RangeError(`Unknown date filter: ${date}`);
}

export const folderLabel = (folder: string | null): string =>
  folder
    ? folder
        .replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop() || folder
    : 'No folder';

export const optionLabel = (options: readonly (readonly [string, string])[], value: string) =>
  options.find(([key]) => key === value)?.[1] ?? options[0][1];

/** "Stopped Oct 28, 9:47 AM" or "Last active Oct 28, 9:47 AM". */
export function stoppedLabel(group: SearchGroupLabelInput): string | null {
  if (group.running) return null;
  const format = (ms: number) =>
    new Date(ms).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  if (Number.isFinite(group.stopped_at_ms))
    return `Stopped ${format(group.stopped_at_ms as number)}`;
  if (Number.isFinite(group.last_active_at_ms)) {
    return `Last active ${format(group.last_active_at_ms as number)}`;
  }
  return 'Stopped';
}

/** Expanded "remaining" sections in the URL: "<session id>:<pages>,..." (Owner Q9 A). */
export function parseExpanded(value: string | null): Map<string, number> {
  const expanded = new Map<string, number>();
  (value || '').split(',').forEach((part) => {
    const index = part.lastIndexOf(':');
    const id = index > 0 ? decodeURIComponent(part.slice(0, index)) : '';
    const pages = Number(part.slice(index + 1));
    if (id && Number.isSafeInteger(pages) && pages > 0) expanded.set(id, pages);
  });
  return expanded;
}

export function formatExpanded(expanded: Map<string, number>): string {
  return [...expanded.entries()]
    .map(([id, pages]) => `${encodeURIComponent(id)}:${pages}`)
    .join(',');
}
