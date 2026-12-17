// P443: the router is rebuilt whenever the window crosses a phone, tablet or
// desktop width (App.tsx creates it with the screen size). Its history type and
// basename belong to the document, decided once from the first URL. A rebuild
// while the document shows a Chat-client page outside /app/ (Message Search at
// /home/search/) must not switch to the build base: that page would then lie
// outside the router, which renders nothing.

export type RouterDocumentBase = { hash: boolean; basename?: string };

export function resolveRouterDocumentBase(
  previous: RouterDocumentBase | undefined,
  input: {
    hashRouterEnabled: boolean;
    hashRouterBasename?: string;
    migratedAppPath: boolean;
    buildBase: string;
  }
): RouterDocumentBase {
  if (previous) return previous;
  if (input.hashRouterEnabled && !input.migratedAppPath) {
    return { hash: true, basename: input.hashRouterBasename };
  }
  return { hash: false, basename: input.migratedAppPath ? '/' : input.buildBase };
}
