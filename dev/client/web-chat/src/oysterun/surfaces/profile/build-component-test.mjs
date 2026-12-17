import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const support = path.join(directory, 'ProfileSurface.test-support.tsx');
const output =
  process.argv[2] || path.resolve(directory, '../../../.p273-profile-component-test.mjs');

await build({
  entryPoints: [path.join(directory, 'ProfileSurface.component.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-router-dom', 'react-test-renderer'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'profile-component-test-boundary',
      setup(builder) {
        builder.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: support }));
        builder.onResolve({ filter: /useOysterunSettingsResync$/ }, () => ({ path: support }));
        builder.onResolve({ filter: /SessionSurfaceStatus$/ }, () => ({ path: support }));
        builder.onResolve({ filter: /ProfileSurface\.css$/ }, () => ({
          path: 'empty-css',
          namespace: 'p273',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'p273' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
