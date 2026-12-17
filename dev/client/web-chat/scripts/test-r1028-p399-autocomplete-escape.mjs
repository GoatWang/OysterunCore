import { mkdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const outputRoot = path.join(webChat, 'node_modules/.cache/r1028-p399');
const output = path.join(outputRoot, `autocomplete-${process.pid}.mjs`);
mkdirSync(outputRoot, { recursive: true });

await build({
  entryPoints: [
    path.join(webChat, 'src/app/components/editor/autocomplete/AutocompleteMenu.escape.test.tsx'),
  ],
  outfile: output,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: ['react', 'react/jsx-runtime', 'react-test-renderer'],
  sourcemap: 'inline',
  plugins: [
    {
      name: 'r1028-autocomplete-support',
      setup(builder) {
        builder.onResolve({ filter: /^folds$/ }, () => ({
          path: 'folds-support',
          namespace: 'r1028-folds',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'r1028-folds' }, () => ({
          contents: `
            import React from 'react';
            export const Header = (props) => React.createElement('div', props, props.children);
            export const Menu = (props) => React.createElement('div', props, props.children);
            export const Scroll = (props) => React.createElement('div', props, props.children);
            export const config = { space: { S200: '4px' } };
          `,
          loader: 'js',
          resolveDir: webChat,
        }));
        builder.onResolve({ filter: /utils\/keyboard$/ }, () => ({
          path: 'keyboard-support',
          namespace: 'r1028-keyboard',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'r1028-keyboard' }, () => ({
          contents: 'export const preventScrollWithArrowKey = () => undefined;',
          loader: 'js',
        }));
        builder.onResolve({ filter: /\.css$/ }, () => ({
          path: 'empty-css',
          namespace: 'r1028-css',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'r1028-css' }, () => ({
          contents: '',
          loader: 'js',
        }));
      },
    },
  ],
});

await import(`${pathToFileURL(output).href}?r1028=${Date.now()}`);
