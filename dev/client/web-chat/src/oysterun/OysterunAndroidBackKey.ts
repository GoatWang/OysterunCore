import { App } from '@capacitor/app';
import { isOysterunAndroidApp } from './device/OysterunDevice';
import { OYSTERUN_SESSIONS_ENTRY_PATH } from './OysterunEntryDestination';

// P598 (Owner 2026-11-20 "we have the prev page map is it correct why not align it?"): the Android back key follows
// the App's own ← map instead of the WebView history.
//   1. An open drawer, menu or dialog closes first (the same Escape the page already handles).
//   2. A page with ← does what its ← does. Each ← control carries data-oysterun-back-action="primary"; a page whose ←
//      can be disabled (the in-app browser's previous page) also marks its way out with "exit".
//   3. A first-level page (no ←) has no target: see OYSTERUN_ANDROID_FIRST_LEVEL_BACK.
//   P648 (Assistant, P598 back-key rule): only the Chat home is that first-level page. A page opened from the drawer
//   or a menu without ← (Scheduler, Host Preferences, Usage, Explorer, Session Setup, Terminal) goes back to the Chat
//   entry (the last Chat viewed while it runs), as the drawer's way back would; only the Chat home leaves the App.

export const OYSTERUN_BACK_ACTION_ATTRIBUTE = 'data-oysterun-back-action';

// Owner decision point: what back does on a first-level page. Assistant default, adopted while the Owner has not
// objected (proposal "Owner 決定 2026-11-20"): Android convention, the App goes to the background.
export type OysterunAndroidFirstLevelBack = 'background';
export const OYSTERUN_ANDROID_FIRST_LEVEL_BACK: OysterunAndroidFirstLevelBack = 'background';

// Folds menus, pop-outs and modals (the Chat ⋮ menu, the model picker, ...) render into #portalContainer without a
// role; the rest mark themselves with ARIA.
// The Chat home: a Session's Chat, the Chat entry (which shows "No sessions yet" when nothing runs) and /app.
const CHAT_HOME_PATH = /^\/app(?:\/sessions(?:\/[^/]+\/chat)?)?\/?$/;

const OVERLAY_SELECTOR =
  '#portalContainer > *, [aria-modal="true"], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export type OysterunBackKeyStep =
  | { kind: 'close_overlay'; overlay: Element }
  | { kind: 'back_action'; control: HTMLElement }
  | { kind: 'to_chat' }
  | { kind: 'first_level'; action: OysterunAndroidFirstLevelBack };

function isShown(element: Element): boolean {
  if (!element.getClientRects().length) return false;
  const style = window.getComputedStyle(element);
  return style.visibility !== 'hidden' && style.display !== 'none';
}

function isEnabled(element: HTMLElement): boolean {
  return (
    !(element as HTMLButtonElement).disabled && element.getAttribute('aria-disabled') !== 'true'
  );
}

function lastShown(elements: Iterable<Element>): Element | undefined {
  return Array.from(elements).filter(isShown).pop();
}

// An element with an overlay role that Escape does not close (for example an always-visible list) is skipped
// afterwards, so back never stops at it.
const notClosedByEscape = new WeakSet<Element>();

export function decideOysterunBackKeyStep(root: ParentNode = document): OysterunBackKeyStep {
  const overlay = lastShown(
    Array.from(root.querySelectorAll(OVERLAY_SELECTOR)).filter(
      (element) => !notClosedByEscape.has(element)
    )
  );
  if (overlay) return { kind: 'close_overlay', overlay };
  const usable = (kind: 'primary' | 'exit') =>
    Array.from(
      root.querySelectorAll<HTMLElement>(`[${OYSTERUN_BACK_ACTION_ATTRIBUTE}="${kind}"]`)
    ).find((element) => isShown(element) && isEnabled(element));
  const control = usable('primary') ?? usable('exit');
  if (control) return { kind: 'back_action', control };
  if (!CHAT_HOME_PATH.test(window.location.pathname)) return { kind: 'to_chat' };
  return { kind: 'first_level', action: OYSTERUN_ANDROID_FIRST_LEVEL_BACK };
}

function sendEscape(overlay: Element): void {
  const active = document.activeElement;
  const target = active instanceof HTMLElement && overlay.contains(active) ? active : overlay;
  target.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
      bubbles: true,
      cancelable: true,
    })
  );
}

const OVERLAY_CLOSE_WAIT_MS = 150;

export async function runOysterunBackKeyStep(step: OysterunBackKeyStep): Promise<void> {
  if (step.kind === 'close_overlay') {
    sendEscape(step.overlay);
    await new Promise((resolve) => {
      window.setTimeout(resolve, OVERLAY_CLOSE_WAIT_MS);
    });
    if (!step.overlay.isConnected || !isShown(step.overlay)) return;
    notClosedByEscape.add(step.overlay);
    await runOysterunBackKeyStep(decideOysterunBackKeyStep());
    return;
  }
  if (step.kind === 'back_action') {
    step.control.click();
    return;
  }
  if (step.kind === 'to_chat') {
    // Outside React: the router follows the history change on popstate (as OysterunHostAuthBoundary does).
    window.history.replaceState(null, '', OYSTERUN_SESSIONS_ENTRY_PATH);
    window.dispatchEvent(new PopStateEvent('popstate'));
    return;
  }
  if (step.action === 'background') await App.minimizeApp();
}

let installed = false;

export function installOysterunAndroidBackKey(): void {
  if (installed || !isOysterunAndroidApp()) return;
  installed = true;
  // A listener replaces Capacitor's default (WebView history back). Pages outside the App, such as an external link
  // opened in the App, have no listener and keep the default, so back still returns from them.
  void App.addListener('backButton', () => {
    void runOysterunBackKeyStep(decideOysterunBackKeyStep());
  });
}
