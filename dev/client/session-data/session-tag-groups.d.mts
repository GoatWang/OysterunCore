export type SessionTagLabelDecoration = {
  primary_tag_label?: string | null;
};

export type SessionTagGroup<Row> = {
  identity: string;
  label: string;
  rows: Row[];
};

export function normalizeSessionTagIdentity(value: unknown): string;
export function canonicalClientSessionTags(row: unknown): string[];
export function groupRunningSessionsByPrimaryTag<Row>(rows?: Row[]): {
  untagged: Row[];
  groups: SessionTagGroup<Row>[];
};
export function sessionTagExpansionStorageKey(hostStackScope: string): string;
export function readSessionTagExpansionState(
  storage: Storage | null,
  hostStackScope: string
): Record<string, boolean>;
export function writeSessionTagExpansionState(
  storage: Storage | null,
  hostStackScope: string,
  state: Record<string, boolean>
): void;
export function isSessionTagGroupExpanded(
  state: Record<string, boolean>,
  identity: string
): boolean;
export type SessionTagExpansionStateOwner = {
  getState(): Record<string, boolean>;
  subscribe(listener: (state: Record<string, boolean>) => void): () => void;
  setExpanded(identity: string, expanded: boolean): boolean;
  toggleExpanded(identity: string): boolean;
  setAllExpanded(identities: Iterable<string>, expanded: boolean): boolean;
};
export function getSessionTagExpansionStateOwner(
  storage: Storage,
  hostStackScope: string,
  eventTarget?: Pick<Window, "addEventListener">
): SessionTagExpansionStateOwner;
export const STOPPED_SESSIONS_GROUP_IDENTITY: string;
export function isStoppedSessionsGroupExpanded(state: Record<string, boolean> | undefined): boolean;
