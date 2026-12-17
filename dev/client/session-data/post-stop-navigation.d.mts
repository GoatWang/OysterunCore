export const POST_STOP_COUNTS_COLLAPSED_TAG_GROUPS: boolean;

export type PostStopSessionRow = {
  kind: 'running' | 'history';
  session_id: string;
  tags?: string[];
};

export type PostStopDestination =
  | { kind: 'session'; sessionId: string }
  | { kind: 'no_session' };

export type PostStopPage = 'chat' | 'subpage' | 'other';

export function sidebarLiveSessionOrder<Row extends PostStopSessionRow>(
  rows: Row[],
  options?: {
    tagExpansionState?: Record<string, boolean>;
    includeCollapsedGroups?: boolean;
  }
): Row[];

export function classifyPostStopPage(input: {
  stoppedSessionId: string;
  currentSessionId?: string;
  pageSessionId?: string;
  pageSurface?: string;
  chatClientPage?: boolean;
}): PostStopPage;

export function resolvePostStopDestination(input: {
  rows: PostStopSessionRow[];
  stoppedSessionId: string;
  tagExpansionState?: Record<string, boolean>;
  includeCollapsedGroups?: boolean;
}): PostStopDestination;
