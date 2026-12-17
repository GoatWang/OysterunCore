import React from 'react';

// P619: a page opened before a Host update still runs the old build, and its lazily
// loaded files no longer exist on the Host (404). Reload the page once so it loads the
// current build at the same address; a second failure soon after is shown to the user
// (OysterunRouteErrorScreen) instead of reloading again. Other errors are not reloads.

export const CHUNK_RELOAD_STORAGE_KEY = 'oysterun.chunkReloadAt';
export const CHUNK_RELOAD_WINDOW_MS = 30_000;

// WebKit (iPhone App, Safari), Chromium, Firefox, and Vite's preload of a file's styles.
const CHUNK_LOAD_ERROR =
  /Importing a module script failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Unable to preload CSS/i;

export const isChunkLoadError = (error: unknown): boolean =>
  error instanceof Error && CHUNK_LOAD_ERROR.test(error.message);

export type ChunkReloadDeps = {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  reload: () => void;
  now: () => number;
};

export const loadWithChunkReload = async <T>(
  importer: () => Promise<T>,
  deps: ChunkReloadDeps
): Promise<T> => {
  try {
    const module = await importer();
    deps.storage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
    return module;
  } catch (error) {
    if (!isChunkLoadError(error)) throw error;
    const last = Number(deps.storage.getItem(CHUNK_RELOAD_STORAGE_KEY));
    if (Number.isFinite(last) && last > 0 && deps.now() - last < CHUNK_RELOAD_WINDOW_MS) {
      throw error;
    }
    deps.storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(deps.now()));
    deps.reload();
    return new Promise<T>(() => {
      // The page is being replaced; never settle so the old build renders nothing.
    });
  }
};

export const lazyWithChunkReload = <T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>
) =>
  React.lazy(() =>
    loadWithChunkReload(importer, {
      storage: window.sessionStorage,
      reload: () => window.location.reload(),
      now: () => Date.now(),
    })
  );
