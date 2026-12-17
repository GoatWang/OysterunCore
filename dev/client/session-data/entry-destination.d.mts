import type { PostStopSessionRow } from './post-stop-navigation.mjs';

export type EntryDestination = { kind: 'session'; sessionId: string } | { kind: 'no_session' };
export function resolveEntryDestination(input: {
  rows: PostStopSessionRow[];
  lastChatSessionId?: string | null;
  tagExpansionState?: Record<string, boolean>;
  includeCollapsedGroups?: boolean;
}): EntryDestination;
