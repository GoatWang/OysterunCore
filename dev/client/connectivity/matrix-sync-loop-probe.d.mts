export const MATRIX_SYNC_LOOP_STALL_MS: number;
export const STORE_RELEASE_AFTER_MS: number;
export type MatrixSyncLoopDiagnostic = Record<string, string | number>;
export type MatrixSyncLoopProbe = {
  wrapFetch(fetchFn: typeof fetch): typeof fetch;
  wrapStore<T extends object>(store: T): T;
  attach(client: unknown): MatrixSyncLoopProbe;
  snapshot(reason: string, extra?: Record<string, string | number>): MatrixSyncLoopDiagnostic;
  dispose(): void;
};
export function createMatrixSyncLoopProbe(options: {
  report: (event: MatrixSyncLoopDiagnostic) => void;
  now?: () => number;
  stallAfterMs?: number;
  checkEveryMs?: number;
  storeReleaseAfterMs?: number;
  windowRef?: unknown;
  documentRef?: unknown;
}): MatrixSyncLoopProbe;
