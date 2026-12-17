import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const output = process.argv[2] || path.resolve(directory, '../../../.p273-preview-parser-test.cjs');

await build({
  entryPoints: [path.join(directory, 'react-custom-html-parser.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'cjs',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-test-renderer'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'parser-test-styles',
      setup(builder) {
        builder.onResolve({ filter: /CustomHtml\.css$/ }, () => ({
          path: path.join(directory, 'react-custom-html-parser.test.css.ts'),
        }));
      },
    },
  ],
});
