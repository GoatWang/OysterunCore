import { setFileScope } from '@vanilla-extract/css/fileScope';

setFileScope('src/oysterun/surfaces/standalone/StandaloneSurface.css.ts', 'cinny');

const storage = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
};

globalThis.window = {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  clearInterval,
  clearTimeout,
  setInterval,
  setTimeout,
  location: {
    href: 'https://host.example/app/web',
    origin: 'https://host.example',
    pathname: '/app/web',
  },
  localStorage: storage(),
  sessionStorage: storage(),
  fetch: globalThis.fetch,
};
// The App's index.html viewport (P350: the Browser surface swaps in a zoomable copy while it is open).
let viewportMeta;
const metaElement = (content) => {
  const attributes = new Map([
    ['name', 'viewport'],
    ['content', content],
  ]);
  const element = {
    getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, String(value)),
    cloneNode: () => metaElement(attributes.get('content')),
    replaceWith: (next) => {
      if (viewportMeta === element) viewportMeta = next;
    },
  };
  return element;
};
viewportMeta = metaElement('width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover');
globalThis.document = {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  visibilityState: 'visible',
  querySelector: (selector) => (selector === 'meta[name="viewport"]' ? viewportMeta : null),
};
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { clipboard: { writeText: async () => undefined } },
});
