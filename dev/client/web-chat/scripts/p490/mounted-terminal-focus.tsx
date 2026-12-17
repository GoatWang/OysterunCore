import assert from 'node:assert/strict';
import React from 'react';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { TerminalSurface } from '../../src/oysterun/surfaces/terminal/TerminalSurface';
import {
  TERMINAL_KEYBOARD_STAND_IN_ATTRIBUTE,
  holdKeyboardForMenuPath,
  holdKeyboardForTerminal,
} from '../../src/oysterun/surfaces/terminal/terminalKeyboardHandoff';

const device = (globalThis as any).__p490Device as {
  touch: boolean;
  iosApp: boolean;
  slowAllow: boolean;
  releaseAllow: () => void;
  calls: string[];
};
document.addEventListener('focusin', (event) => {
  if ((event.target as Element).closest('.xterm')) device.calls.push('focus');
});
const standIn = () => document.querySelector(`[${TERMINAL_KEYBOARD_STAND_IN_ATTRIBUTE}]`);

async function open() {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(TerminalSurface));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const textarea = host.querySelector('.xterm textarea');
  assert(textarea, 'xterm input is mounted');
  return {
    textarea,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

function resetFocus() {
  (document.activeElement as HTMLElement | null)?.blur?.();
  device.calls.length = 0;
}

export async function run() {
  // Stand-in field: only for Terminal, only on touch, focused inside the tap.
  resetFocus();
  device.touch = false;
  holdKeyboardForTerminal();
  assert.equal(standIn(), null, 'a mouse device needs no stand-in');
  device.touch = true;
  holdKeyboardForMenuPath('/app/settings');
  assert.equal(standIn(), null, 'other menu items are unchanged');
  holdKeyboardForMenuPath('/app/terminal');
  assert(standIn(), 'the Terminal menu tap adds the stand-in');
  assert.equal(document.activeElement, standIn(), 'and focuses it inside the tap');
  holdKeyboardForTerminal();
  assert.equal(document.querySelectorAll(`[${TERMINAL_KEYBOARD_STAND_IN_ATTRIBUTE}]`).length, 1, 'never two');
  const other = document.createElement('input');
  document.body.append(other);
  other.focus();
  assert.equal(standIn(), null, 'focus moving anywhere else removes it');
  other.remove();

  // Desktop: focus in the terminal on open, as before.
  resetFocus();
  device.touch = false;
  let terminal = await open();
  let focusedAfterNew = false;
  try {
    assert.equal(document.activeElement, terminal.textarea, 'desktop opens with focus in the terminal');

    // P548: clicking + moves focus back into the same xterm input after the new
    // shell request finishes. Immediate typing reaches the terminal; Space and
    // Enter cannot activate the + button and open more shells.
    const add = document.querySelector<HTMLButtonElement>('.terminal-tab-add');
    assert(add, 'the mounted real TerminalSurface has its + button');
    await act(async () => {
      // jsdom's click() does not perform the browser's pointer-focus default.
      // Put focus where a real pointer click puts it before running the real handler.
      add.focus();
      assert.equal(document.activeElement, add, 'the pointer starts on +');
      add.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    focusedAfterNew = document.activeElement === terminal.textarea;
    if (focusedAfterNew) {
      const xterm = (globalThis as any).__p460Terminal;
      xterm.type('typed-after-new');
      assert.match(xterm.element.textContent, /typed-after-new/, 'typing immediately after + reaches the terminal');
      xterm.type(' \r');
      assert.equal((globalThis as any).__p548CreateNewStarts, 1, 'Space and Enter do not open another shell');
    }
  } finally {
    await terminal.close();
  }
  assert.equal(focusedAfterNew, true, 'a new terminal takes focus from +');

  // Phone browser opened from the menu: focus moves from the stand-in into the terminal.
  resetFocus();
  device.touch = true;
  holdKeyboardForMenuPath('/app/terminal');
  terminal = await open();
  assert.equal(document.activeElement, terminal.textarea, 'touch opens with focus in the terminal');
  assert.equal(standIn(), null, 'the stand-in is gone once the terminal has focus');
  assert.deepEqual(device.calls, ['focus'], 'the browser path asks nothing native');
  await terminal.close();

  // Touch without the menu tap (address bar, reload): focus still lands in the terminal.
  resetFocus();
  terminal = await open();
  assert.equal(document.activeElement, terminal.textarea, 'a direct open also focuses the terminal');
  await terminal.close();

  // iOS App: the native allowance comes first, then the focus.
  resetFocus();
  device.iosApp = true;
  terminal = await open();
  assert.deepEqual(device.calls, ['allow', 'focus'], 'the App allows the keyboard before the focus');
  assert.equal(document.activeElement, terminal.textarea);
  await terminal.close();

  // Leaving before the allowance answers: no focus is set afterwards.
  resetFocus();
  device.slowAllow = true;
  terminal = await open();
  await terminal.close();
  device.releaseAllow();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(device.calls, ['allow'], 'a closed Terminal never takes the focus');
  device.slowAllow = false;
  device.iosApp = false;
}
