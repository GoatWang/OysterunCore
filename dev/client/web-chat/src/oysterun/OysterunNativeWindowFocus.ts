// P635: Android's WebView keeps the page visible and focused (document.visibilityState 'visible', document.hasFocus()
// true, no window blur) while the App is only in the recents overview or under the notification shade, although the
// App's window has lost the focus there; the iPhone App's WKWebView does the same in the App Switcher. The App
// (Android MainActivity.onWindowFocusChanged, iPhone willResignActive/didBecomeActive) tells the page its real window
// focus with this event, and a reply counts as read only while the window has it. In browsers no such event comes and
// the native window counts as focused, so desktop and mobile browsers are unchanged.
export const OYSTERUN_NATIVE_WINDOW_FOCUS_EVENT = 'oysterun-native-window-focus';

type NativeWindowFocusWindow = Window & { __oysterunNativeWindowFocused?: boolean };

export function isOysterunNativeWindowFocused(): boolean {
  return (window as NativeWindowFocusWindow).__oysterunNativeWindowFocused !== false;
}

/** The reader can be looking at the page: it is visible, focused, and (in the App) its window has the focus. */
export function oysterunPageHasReaderFocus(): boolean {
  return (
    document.visibilityState === 'visible' && document.hasFocus() && isOysterunNativeWindowFocused()
  );
}
