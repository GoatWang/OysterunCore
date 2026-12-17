import { createContext, useContext } from 'react';

// P343: open another Session the same way the Session switcher does (binding-ready transition). Session surfaces
// outside Chat (e.g. Profile) use it for in-app links to another Session; null outside the Session shell.
export const OysterunSessionSelectContext = createContext<((sessionId: string) => void) | null>(
  null
);

export function useOysterunSessionSelect(): ((sessionId: string) => void) | null {
  return useContext(OysterunSessionSelectContext);
}
