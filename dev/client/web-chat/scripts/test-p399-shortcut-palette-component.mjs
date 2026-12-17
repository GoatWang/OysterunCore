import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { rmSync } from 'node:fs';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const source = path.join(webChat, 'src/oysterun');
const output = path.join(webChat, '.p399-shortcut-palette-component.mjs');

try {
await build({
  entryPoints: [path.join(source, 'OysterunShortcutPalette.component.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-test-renderer'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'p399-shortcut-palette-test-boundary',
      setup(builder) {
        builder.onResolve({ filter: /^react-dom$/ }, () => ({
          path: path.join(source, 'OysterunShortcutPalette.test-support.tsx'),
        }));
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'empty-css', namespace: 'p399' }));
        builder.onLoad({ filter: /.*/, namespace: 'p399' }, () => ({ contents: '', loader: 'js' }));
        // Provider avatar images (ROUND_20261028 design 1): a file name stands in for the asset URL.
        builder.onResolve({ filter: /\.(png|svg)$/ }, (args) => ({ path: path.basename(args.path), namespace: 'p399-asset' }));
        builder.onLoad({ filter: /.*/, namespace: 'p399-asset' }, (args) => ({
          contents: `export default ${JSON.stringify(`/assets/${args.path}`)};`,
          loader: 'js',
        }));
      },
    },
  ],
});

await import(`${pathToFileURL(output).href}?p399=${Date.now()}`);
} finally {
  rmSync(output, { force: true });
}
