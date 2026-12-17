// P348: node:test environment for the background work panel component test (vanilla-extract file scopes and the
// window timers the panel uses).
import { setFileScope } from '@vanilla-extract/css/fileScope';

setFileScope('src/oysterun/OysterunBackgroundWorkPanel.css.ts', 'cinny');
globalThis.window = {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
};
