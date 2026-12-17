import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const output =
  process.argv[2] || path.resolve(directory, '../../../.p273-preview-component-test.mjs');

await build({
  entryPoints: [path.join(directory, 'PreviewSurface.component.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-test-renderer'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'preview-test-styles',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/PreviewSurface$/ }, (args) => {
          if (!process.env.P273_PREVIEW_COMPONENT_SOURCE || !args.importer.endsWith('.test.tsx')) {
            return undefined;
          }
          return { path: path.resolve(process.env.P273_PREVIEW_COMPONENT_SOURCE) };
        });
        builder.onResolve({ filter: /PreviewSurface\.css$/ }, () => ({
          path: path.join(directory, 'PreviewSurface.test.css.ts'),
        }));
      },
    },
  ],
});
