import { createContext, useContext } from 'react';
import { MatrixClient } from 'matrix-js-sdk';

const MatrixClientContext = createContext<MatrixClient | null>(null);

export const MatrixClientProvider = MatrixClientContext.Provider;

export function useMatrixClient(): MatrixClient {
  const mx = useContext(MatrixClientContext);
  if (!mx) throw new Error('MatrixClient not initialized!');
  return mx;
}

// P398: pages that also open without a Chat (Message Search from the
// Sessions page) read the Chat client only when one is mounted.
export function useOptionalMatrixClient(): MatrixClient | null {
  return useContext(MatrixClientContext);
}
