import { App } from '@capacitor/app';

// P493 correction 1: one call per return to the foreground, in the App and in a browser. Capacitor's App plugin
// reports both (natively, and on the web it turns the page's visibilitychange into appStateChange), so listening
// to visibilitychange as well would run the callback twice.
export function subscribeOysterunAppForeground(listener: () => void): () => void {
  const handle = App.addListener('appStateChange', ({ isActive }) => {
    if (isActive) listener();
  });
  return () => {
    void handle.then((registered) => registered.remove());
  };
}
