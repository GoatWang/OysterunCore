import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const repository = execFileSync('git', ['rev-parse', '--show-toplevel'], {
  cwd: directory,
  encoding: 'utf8',
}).trim();
const revision = process.argv[2];
const output = process.argv[3];
if (!revision || !output)
  throw new Error('usage: build-revision-component-test.mjs REVISION OUTPUT');
const sourcePath = 'dev/client/web-chat/src/oysterun/surfaces/profile/ProfileSurface.tsx';
const source = execFileSync('git', ['show', `${revision}:${sourcePath}`], {
  cwd: repository,
  encoding: 'utf8',
});
const support = path.join(directory, 'ProfileSurface.test-support.tsx');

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
      name: 'revision-profile-boundary',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/ProfileSurface$/ }, () => ({
          path: sourcePath,
          namespace: 'revision',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'revision' }, () => ({
          contents: source,
          loader: 'tsx',
        }));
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
