import { isOysterunTouchPlatform } from '../../device/OysterunDevice';

// P490: a phone browser shows the on-screen keyboard only for a focus set inside
// a tap, and Terminal's own input does not exist yet when the tap that opens it
// runs. A stand-in field focused in that tap brings the keyboard up; Terminal
// moves the focus into its input when it opens, and the keyboard stays.
export const TERMINAL_KEYBOARD_STAND_IN_ATTRIBUTE = 'data-oysterun-terminal-keyboard-stand-in';
export const TERMINAL_PATH = '/app/terminal';

export function holdKeyboardForTerminal(
  doc: Document = document,
  touch: boolean = isOysterunTouchPlatform()
): void {
  if (!touch) return;
  releaseTerminalKeyboardStandIn(doc);
  const field = doc.createElement('textarea');
  field.setAttribute(TERMINAL_KEYBOARD_STAND_IN_ATTRIBUTE, 'true');
  field.setAttribute('aria-hidden', 'true');
  field.tabIndex = -1;
  // 16px keeps iOS from zooming into the field.
  field.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px;pointer-events:none;';
  // Gone as soon as focus moves on: into Terminal, or anywhere else.
  field.addEventListener('blur', () => field.remove());
  doc.body.appendChild(field);
  field.focus({ preventScroll: true });
}

export function releaseTerminalKeyboardStandIn(doc: Document = document): void {
  doc.querySelectorAll(`[${TERMINAL_KEYBOARD_STAND_IN_ATTRIBUTE}]`).forEach((field) => field.remove());
}

// The shared Host menu calls this inside the tap on one of its items.
export function holdKeyboardForMenuPath(path: string): void {
  if (path === TERMINAL_PATH) holdKeyboardForTerminal();
}
