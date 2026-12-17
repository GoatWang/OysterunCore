import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const outputRoot = path.join(webChat, 'node_modules/.cache/r1028-p399');
mkdirSync(outputRoot, { recursive: true });
const emptyCssPlugin = {
  name: 'r1028-empty-css',
  setup(builder) {
    builder.onResolve({ filter: /\.css$/ }, () => ({
      path: 'empty-css',
      namespace: 'r1028',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'r1028' }, () => ({
      contents: '',
      loader: 'js',
    }));
  },
};
const providerAvatarAssetPlugin = {
  name: 'r1028-provider-avatar-assets',
  setup(builder) {
    builder.onResolve({ filter: /\.(png|svg)$/ }, (args) => ({
      path: path.basename(args.path),
      namespace: 'r1028-asset',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'r1028-asset' }, (args) => ({
      contents: `export default ${JSON.stringify(`/assets/${args.path}`)};`,
      loader: 'js',
    }));
  },
};

const buildAndImport = async (name, entryPoint, plugins = []) => {
  const output = path.join(outputRoot, `r1028-p399-${name}-${process.pid}.mjs`);
  await build({
    entryPoints: [entryPoint],
    outfile: output,
    bundle: true,
    format: 'esm',
    platform: 'node',
    external: ['react', 'react/jsx-runtime', 'react-test-renderer'],
    sourcemap: 'inline',
    plugins: [...plugins, providerAvatarAssetPlugin, emptyCssPlugin],
  });
  await import(`${pathToFileURL(output).href}?r1028=${Date.now()}`);
};

const oysterun = path.join(webChat, 'src/oysterun');
await buildAndImport('palette', path.join(oysterun, 'OysterunShortcutPalette.component.test.tsx'), [
  {
    name: 'r1028-react-dom-portal',
    setup(builder) {
      builder.onResolve({ filter: /^react-dom$/ }, () => ({
        path: 'react-dom-support',
        namespace: 'r1028-portal',
      }));
      builder.onLoad({ filter: /.*/, namespace: 'r1028-portal' }, () => ({
        contents: 'export const createPortal = (children) => children;',
        loader: 'js',
      }));
    },
  },
]);

await buildAndImport('preview', path.join(oysterun, 'preview/PreviewSurface.component.test.tsx'), [
  {
    name: 'r1028-preview-styles',
    setup(builder) {
      builder.onResolve({ filter: /PreviewSurface\.css$/ }, () => ({
        path: path.join(oysterun, 'preview/PreviewSurface.test.css.ts'),
      }));
    },
  },
]);
