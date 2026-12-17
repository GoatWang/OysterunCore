import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const directory = path.dirname(fileURLToPath(import.meta.url));
const support = path.join(directory, 'CommandAutocomplete.test-support.tsx');
const output =
  process.argv[2] ||
  path.resolve(directory, '../../../../.p402-command-autocomplete-component-test.mjs');

await build({
  entryPoints: [path.join(directory, 'CommandAutocomplete.component.test.tsx')],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-test-renderer', 'slate'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'command-autocomplete-component-test-boundary',
      setup(builder) {
        for (const filter of [
          /^folds$/,
          /^matrix-js-sdk$/,
          /\/components\/editor$/,
          /\/hooks\/useCommands$/,
          /\/hooks\/useMatrixClient$/,
          /\/hooks\/useAsyncSearch$/,
          /\/hooks\/useKeyDown$/,
          /\/utils\/keyboard$/,
          /OysterunHostClient$/,
          /OysterunSendAdapter$/,
        ]) {
          builder.onResolve({ filter }, () => ({ path: support }));
        }
      },
    },
  ],
});
