// P484 component test support: stands in for the Host client and the device check (component suite only).
type Runtime = { request: (path: string, init?: RequestInit) => Promise<unknown>; app?: boolean };
const runtime = () => (globalThis as typeof globalThis & { __p484Runtime: Runtime }).__p484Runtime;
export const requestOysterunSessionSurface = (path: string, init?: RequestInit) => runtime().request(path, init);
export const isOysterunNativeApp = () => runtime().app === true;
export const getOysterunAppStartPageUrl = () => 'capacitor://localhost/index.html';
export const showOysterunShellNotice = () => undefined;
