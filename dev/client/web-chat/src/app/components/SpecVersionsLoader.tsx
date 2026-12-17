import { ReactNode, useCallback, useEffect, useState } from 'react';
import { AsyncStatus, useAsyncCallback } from '../hooks/useAsyncCallback';
import { SpecVersions, specVersions } from '../cs-api';

type SpecVersionsLoaderProps = {
  baseUrl: string;
  requestVersions?: typeof fetch;
  // A request that never answers becomes the error (with Retry) after this.
  timeoutMs?: number;
  // Each change asks again, unless the versions already loaded.
  reloadSignal?: number;
  fallback?: () => ReactNode;
  error?: (err: unknown, retry: () => void, ignore: () => void) => ReactNode;
  children: (versions: SpecVersions) => ReactNode;
};
export function SpecVersionsLoader({
  baseUrl,
  requestVersions = fetch,
  timeoutMs,
  reloadSignal = 0,
  fallback,
  error,
  children,
}: SpecVersionsLoaderProps) {
  const [state, load] = useAsyncCallback(
    useCallback(() => {
      const controller = new AbortController();
      const request = specVersions((input, init) =>
        requestVersions(input, { ...init, signal: controller.signal }), baseUrl);
      if (!timeoutMs) return request;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('The homeserver did not answer in time.'));
          controller.abort();
        }, timeoutMs);
      });
      return Promise.race([request, limit]).finally(() => clearTimeout(timer));
    }, [baseUrl, timeoutMs, requestVersions])
  );
  const [ignoreError, setIgnoreError] = useState(false);

  const ignoreCallback = useCallback(() => setIgnoreError(true), []);

  // A failed check is shown through the state (error with Retry).
  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const loaded = state.status === AsyncStatus.Success;
  useEffect(() => {
    if (reloadSignal && !loaded) {
      setIgnoreError(false);
      load().catch(() => undefined);
    }
    // Only a new signal asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSignal]);

  if (state.status === AsyncStatus.Idle || state.status === AsyncStatus.Loading) {
    return fallback?.();
  }

  if (!ignoreError && state.status === AsyncStatus.Error) {
    return error?.(state.error, load, ignoreCallback);
  }

  return children(
    state.status === AsyncStatus.Success
      ? state.data
      : {
          versions: [],
        }
  );
}
