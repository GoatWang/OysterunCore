import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const support = path.join(directory, 'ExplorerSurfaces.test-support.tsx');
const output = process.argv[2] || path.resolve(directory, '../../../.p295-explorer-surfaces-test.mjs');

await build({
  entryPoints: [path.join(directory, 'ExplorerSurfaces.component.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-router-dom', 'react-test-renderer', 'jsdom'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'explorer-surfaces-test-boundary',
      setup(builder) {
        builder.onResolve(
          { filter: /(OysterunHostClient|SessionSurfaceStatus|ExplorerHostAdapter|ExplorerSurfaces\.test-support)$/ },
          () => ({ path: support })
        );
        builder.onResolve({ filter: /\.css$/ }, () => ({ path: 'empty-css', namespace: 'p295' }));
        builder.onLoad({ filter: /.*/, namespace: 'p295' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
