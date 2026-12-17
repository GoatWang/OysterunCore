import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const output =
  process.argv[2] || path.resolve(directory, '../../.p417-reference-composer-test.mjs');

await build({
  entryPoints: [path.join(directory, 'OysterunReferenceComposer.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'slate', 'slate-react'],
  sourcemap: 'inline',
});
