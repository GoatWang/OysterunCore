export const PAGE_STARTUP_GET_PATHS: readonly string[];

export type MatrixPageStartupCache = {
  startupFetch(fetchFn: typeof fetch): typeof fetch;
  seedSyncFilter(mx: unknown, userId: string, FilterClass: unknown): boolean;
};

export function createMatrixPageStartupCache(): MatrixPageStartupCache;
