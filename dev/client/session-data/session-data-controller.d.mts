export type SessionDataSnapshot = {
  scope: string;
  generation: number;
  collection_id: string | null;
  collection_revision: number | null;
  stopped_count: number | null;
  core_status: "unknown" | "ready" | "failed";
  decoration_status: "unknown" | "ready" | "failed";
  rows: ReadonlyArray<Record<string, unknown> & { session_id: string }>;
  previews: ReadonlyArray<Record<string, unknown> & { session_id: string }>;
  unread_session_count: number | null;
  error: string | null;
  updated_at?: number;
};

export function assertSessionMetadataResponse<T>(value: T): T;
export function assertSessionDecorationResponse<T>(value: T): T;
export function assertSessionUnreadProjectionResponse<T>(value: T): T;
export function assertSessionCollectionSnapshot<T>(value: T): T;
export function assertSessionCollectionDelta<T>(value: T): T;
export function createSessionDataController(input: {
  scope: string;
  readMetadata?: () => Promise<unknown> | unknown;
  readCollectionSnapshot?: () => Promise<unknown> | unknown;
  readCollectionDelta?: (input: {
    collectionId: string;
    sinceRevision: number;
  }) => Promise<unknown> | unknown;
  readDecoration: () => Promise<unknown> | unknown;
  now?: () => number;
}): {
  getSnapshot(): SessionDataSnapshot;
  subscribe(listener: (snapshot: SessionDataSnapshot) => void): () => void;
  refreshMetadata(): Promise<SessionDataSnapshot>;
  reconcileCollection(input?: { changed?: boolean }): Promise<SessionDataSnapshot>;
  acceptMetadata(value: unknown): SessionDataSnapshot;
  acceptUnreadProjection(
    value: unknown,
    input?: { generation?: number }
  ): SessionDataSnapshot | null;
  refreshDecoration(input?: {
    changed?: boolean;
  }): Promise<SessionDataSnapshot>;
  refreshAll(): Promise<SessionDataSnapshot>;
  invalidate(): Promise<SessionDataSnapshot>;
  replaceScope(scope: string): void;
  dispose(): void;
  diagnostics(): Record<string, unknown>;
};

export function sessionDataReadyForWrite(snapshot: SessionDataSnapshot): boolean;
export function runWithCurrentSessionData<T>(
  controller: Pick<
    ReturnType<typeof createSessionDataController>,
    "getSnapshot" | "reconcileCollection" | "refreshDecoration"
  >,
  action: (snapshot: SessionDataSnapshot) => Promise<T>,
  input: { isStaleRefusal: (error: unknown) => boolean; unavailableMessage: string }
): Promise<T>;

export const SESSION_DATA_CONTRACTS: Readonly<{
  metadata: string;
  legacy: string;
  liveUnread: string;
  collectionSnapshot: string;
  collectionDelta: string;
}>;
