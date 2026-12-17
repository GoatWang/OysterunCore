export const MANAGED_HOST_UNAVAILABLE_ERROR_CODE: "managed_host_unavailable";
export function watchManagedHostReopen(input: {
  error: unknown;
  subscribe: (listener: (status: Record<string, unknown>) => void) => () => void;
  reopen: () => void;
}): () => void;
