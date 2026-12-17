// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hostServiceDir = dirname(fileURLToPath(import.meta.url));
const rootDir = dirname(hostServiceDir);
const require = createRequire(
  new URL("../dev/client/web-chat/package.json", import.meta.url),
);
const { JSDOM } = require("jsdom");

const entry = `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ThumbnailContent } from '${rootDir}/dev/client/web-chat/src/app/components/message/content/ThumbnailContent.tsx';
  import { ImageContent } from '${rootDir}/dev/client/web-chat/src/app/components/message/content/ImageContent.tsx';
  import { ImageViewer } from '${rootDir}/dev/client/web-chat/src/app/components/image-viewer/ImageViewer.tsx';

  const waitFor = async (predicate, label) => {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Timed out waiting for ' + label);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const root = createRoot(document.getElementById('root'));
  const run = async () => {
    root.render(React.createElement(ThumbnailContent, {
      info: {
        thumbnail_url: 'mxc://p105/thumbnail',
        thumbnail_info: { mimetype: 'image/png' },
      },
      renderImage: (src) => React.createElement('img', { src, alt: 'thumbnail-result' }),
    }));
    await waitFor(
      () => window.__p105MediaCalls.some((entry) => entry.kind === 'download' && entry.url.includes('thumbnail')),
      'ThumbnailContent managed download',
    );

    root.render(React.createElement(ImageContent, {
      body: 'p105 image',
      url: 'mxc://p105/image',
      info: { mimetype: 'image/png' },
      autoPlay: true,
      renderViewer: () => null,
      renderImage: (props) => React.createElement('img', { ...props, alt: props.alt || 'image-result' }),
    }));
    await waitFor(
      () => window.__p105MediaCalls.some((entry) => entry.kind === 'download' && entry.url.includes('/image')),
      'ImageContent managed download',
    );

    root.render(React.createElement(ImageViewer, {
      alt: 'p105-download.png',
      src: 'https://media.invalid/p105/viewer',
      requestClose: () => undefined,
    }));
    await waitFor(
      () => Array.from(document.querySelectorAll('button')).some((button) => button.textContent.includes('Download')),
      'ImageViewer Download button',
    );
    const download = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent.includes('Download'),
    );
    download.click();
    await waitFor(
      () => window.__p105MediaCalls.some((entry) => entry.kind === 'save' && entry.name === 'p105-download.png'),
      'ImageViewer managed download save',
    );

    root.render(React.createElement(ImageViewer, {
      alt: 'p105-blob.png',
      src: 'blob:p105-existing',
      requestClose: () => undefined,
    }));
    await waitFor(
      () =>
        document.body.textContent.includes('p105-blob.png') &&
        Array.from(document.querySelectorAll('button')).some((button) => button.textContent.includes('Download')),
      'ImageViewer blob Download button',
    );
    Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent.includes('Download'),
    ).click();
    await waitFor(
      () => window.__p105MediaCalls.some((entry) => entry.kind === 'save' && entry.name === 'p105-blob.png'),
      'ImageViewer blob direct save',
    );
    root.unmount();
  };
  window.__p105MediaDone = run();
`;

const matrixMock = `
  export const mxcUrlToHttp = (_mx, url) => 'https://media.invalid/' + url.split('/').pop();
  export const downloadMedia = async (url, accessToken) => {
    window.__p105MediaCalls.push({ kind: 'download', url, accessToken });
    return new Blob(['p105-media'], { type: 'image/png' });
  };
  export const downloadEncryptedMedia = async (url, _decrypt, accessToken) => downloadMedia(url, accessToken);
  export const decryptFile = async (buffer, mimeType) => new Blob([buffer], { type: mimeType });
`;
const foldsMock = `
  import React from 'react';
  const clean = (props) => {
    const { children, direction, grow, shrink, alignItems, gap, size, radii, variant, outlined, before, truncate, src, ...rest } = props;
    return { children: [before, children], rest };
  };
  const component = (tag) => React.forwardRef((props, ref) => {
    const { children, rest } = clean(props);
    return React.createElement(tag, { ...rest, ref }, ...children);
  });
  export const as = (render) => React.forwardRef(render);
  export const Box = component('div');
  export const Badge = component('span');
  export const Button = component('button');
  export const Chip = component('button');
  export const Header = component('header');
  export const Icon = component('span');
  export const IconButton = component('button');
  export const Modal = component('div');
  export const Overlay = component('div');
  export const OverlayBackdrop = component('div');
  export const OverlayCenter = component('div');
  export const Spinner = component('span');
  export const Text = component('span');
  export const Tooltip = component('span');
  export const TooltipProvider = component('span');
  export const Icons = { ArrowLeft: '', Minus: '', Plus: '', Download: '', Cross: '', Warning: '' };
`;

const bundle = await require("esbuild").build({
  stdin: {
    contents: entry,
    resolveDir: join(rootDir, "dev/client/web-chat"),
    loader: "tsx",
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  write: false,
  loader: { ".css": "empty" },
  plugins: [
    {
      name: "p105-media-ui-seams",
      setup(build) {
        const seam = (filter, path) =>
          build.onResolve({ filter }, () => ({ path, namespace: "p105" }));
        seam(/utils\/matrix$/, "matrix");
        seam(/hooks\/useMatrixClient$/, "matrix-client");
        seam(/hooks\/useMediaAuthentication$/, "media-auth");
        seam(/hooks\/useZoom$/, "zoom");
        seam(/hooks\/usePan$/, "pan");
        seam(/^folds$/, "folds");
        seam(/^file-saver$/, "file-saver");
        seam(/^focus-trap-react$/, "focus-trap");
        seam(/^react-blurhash$/, "blurhash");
        seam(/\.css(?:\.ts)?$/, "css-module");
        build.onLoad({ filter: /matrix$/, namespace: "p105" }, () => ({
          contents: matrixMock,
          loader: "js",
        }));
        build.onLoad({ filter: /matrix-client$/, namespace: "p105" }, () => ({
          contents: "const client = { getAccessToken: () => 'p105-token' }; export const useMatrixClient = () => client;",
          loader: "js",
        }));
        build.onLoad({ filter: /media-auth$/, namespace: "p105" }, () => ({
          contents: "export const useMediaAuthentication = () => true;",
          loader: "js",
        }));
        build.onLoad({ filter: /zoom$/, namespace: "p105" }, () => ({
          contents: "export const useZoom = () => ({ zoom: 1, zoomIn() {}, zoomOut() {}, setZoom() {} });",
          loader: "js",
        }));
        build.onLoad({ filter: /pan$/, namespace: "p105" }, () => ({
          contents: "export const usePan = () => ({ pan: { x: 0, y: 0 }, cursor: 'default', onMouseDown() {} });",
          loader: "js",
        }));
        build.onLoad({ filter: /folds$/, namespace: "p105" }, () => ({
          contents: foldsMock,
          loader: "js",
          resolveDir: join(rootDir, "dev/client/web-chat"),
        }));
        build.onLoad({ filter: /file-saver$/, namespace: "p105" }, () => ({
          contents: "export default { saveAs(value, name) { window.__p105MediaCalls.push({ kind: 'save', value, name }); } };",
          loader: "js",
        }));
        build.onLoad({ filter: /focus-trap$/, namespace: "p105" }, () => ({
          contents: "import React from 'react'; export default ({ children }) => React.createElement(React.Fragment, null, children);",
          loader: "js",
          resolveDir: join(rootDir, "dev/client/web-chat"),
        }));
        build.onLoad({ filter: /blurhash$/, namespace: "p105" }, () => ({
          contents: "export const BlurhashCanvas = () => null;",
          loader: "js",
        }));
        build.onLoad({ filter: /css-module$/, namespace: "p105" }, () => ({
          contents: "export const ModalWide = ''; export const placeholder = '';",
          loader: "js",
        }));
      },
    },
  ],
});

const dom = new JSDOM('<div id="root"></div>', {
  url: "https://synthetic.invalid/app/sessions",
  runScripts: "outside-only",
  pretendToBeVisual: true,
});
dom.window.__p105MediaCalls = [];
dom.window.URL.createObjectURL = () => "blob:p105-runtime";
dom.window.URL.revokeObjectURL = () => undefined;
dom.window.eval(bundle.outputFiles[0].text);
await dom.window.__p105MediaDone;

assert.deepEqual(
  dom.window.__p105MediaCalls
    .filter(({ kind }) => kind === "download")
    .map(({ url, accessToken }) => ({ url, accessToken })),
  [
    { url: "https://media.invalid/thumbnail", accessToken: "p105-token" },
    { url: "https://media.invalid/image", accessToken: "p105-token" },
    { url: "https://media.invalid/p105/viewer", accessToken: undefined },
  ],
);
assert.equal(
  dom.window.__p105MediaCalls.filter(({ kind }) => kind === "save").length,
  2,
);
assert.equal(
  dom.window.__p105MediaCalls.find(
    ({ kind, name }) => kind === "save" && name === "p105-blob.png",
  )?.value,
  "blob:p105-existing",
);
dom.window.close();

process.stdout.write("ok - P105 media UI callers execute managed downloads\n");
