import { JSDOM } from 'jsdom';
import { setFileScope } from '@vanilla-extract/css/fileScope';

setFileScope('component-test.css.ts', 'oysterun');
const dom = new JSDOM('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover"></head><body></body></html>', {
  url: 'https://host.example/app/',
});
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.location = dom.window.location;
globalThis.Element = dom.window.Element;
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.Node = dom.window.Node;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});
globalThis.window.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const values = new Map();
globalThis.localStorage = {
  getItem: (key) => (values.has(key) ? values.get(key) : null),
  setItem: (key, value) => values.set(key, String(value)),
  removeItem: (key) => values.delete(key),
  clear: () => values.clear(),
};
