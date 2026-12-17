// R1025-F7: when the on-screen keyboard closes, iOS WebKit can leave the page scrolled past its end. This app's page
// is exactly one window high and never scrolls the window itself, so the header moved up and an untappable grey
// strip showed at the bottom until the reader scrolled (phone Chat Session Profile). Once a text field has lost focus
// and no other text field has it, put the window back at the top. The Host's shared pages reset it the same way in
// their viewport script (dev/client/web/src/index.template.html, setAppHeight).
export const OYSTERUN_KEYBOARD_CLOSE_SETTLE_MS = 450;

export function isOysterunTextField(element: Element | null): boolean {
  if (!element) return false;
  return (element as HTMLElement).isContentEditable === true || /^(INPUT|TEXTAREA)$/.test(element.tagName);
}

export function installOysterunKeyboardCloseScrollReset(win: Window = window): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onFocusOut = (event: FocusEvent) => {
    if (!isOysterunTextField(event.target as Element | null)) return;
    if (timer !== undefined) win.clearTimeout(timer);
    // After the keyboard's closing slide; a field that took the focus meanwhile keeps the keyboard and the scroll.
    timer = win.setTimeout(() => {
      timer = undefined;
      if (isOysterunTextField(win.document.activeElement)) return;
      win.scrollTo(0, 0);
    }, OYSTERUN_KEYBOARD_CLOSE_SETTLE_MS);
  };
  win.document.addEventListener('focusout', onFocusOut, true);
  return () => {
    win.document.removeEventListener('focusout', onFocusOut, true);
    if (timer !== undefined) win.clearTimeout(timer);
  };
}
