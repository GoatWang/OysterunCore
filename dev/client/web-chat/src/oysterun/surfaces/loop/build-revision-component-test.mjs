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
const read = (relativePath) =>
  execFileSync('git', ['show', `${revision}:${relativePath}`], {
    cwd: repository,
    encoding: 'utf8',
  });
const surfacePath = 'dev/client/web-chat/src/oysterun/surfaces/loop/LoopSurface.tsx';
const modelPath = 'dev/client/web-chat/src/oysterun/surfaces/loop/loopModel.ts';
const sources = new Map([
  [surfacePath, read(surfacePath)],
  [modelPath, read(modelPath)],
]);
const support = path.join(directory, 'LoopSurface.test-support.tsx');

await build({
  entryPoints: [path.join(directory, 'LoopSurface.component.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-router-dom', 'react-test-renderer'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'revision-loop-boundary',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/LoopSurface$/ }, () => ({
          path: surfacePath,
          namespace: 'revision',
        }));
        builder.onResolve({ filter: /^\.\/loopModel$/, namespace: 'revision' }, () => ({
          path: modelPath,
          namespace: 'revision',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'revision' }, (args) => ({
          contents: sources.get(args.path),
          loader: 'tsx',
        }));
        builder.onResolve({ filter: /OysterunHostClient$/ }, () => ({ path: support }));
        builder.onResolve({ filter: /useOysterunSettingsResync$/ }, () => ({ path: support }));
        builder.onResolve({ filter: /SessionSurfaceStatus$/ }, () => ({ path: support }));
        builder.onResolve({ filter: /LoopSurface\.css$/ }, () => ({
          path: 'empty-css',
          namespace: 'p273',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'p273' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
