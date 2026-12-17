// ROUND_20261028 design 2: runs the File Preview search DOM tests (jsdom) for the Session preview
// (PreviewSurface.session-search.test.tsx), the standalone/Session search contract
// (PreviewSurface.search-dom.test.tsx) and the code preview (PreviewSurface.code-dom.test.tsx). Styles are replaced by the preview test class names.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(webChat, '../../..');
const preview = path.join(webChat, 'src/oysterun/preview');
let failed = 0;
for (const name of ['PreviewSurface.session-search.test.tsx', 'PreviewSurface.search-dom.test.tsx', 'PreviewSurface.code-dom.test.tsx']) {
  const output = path.join(webChat, `.r1028-${name.replace(/\.tsx$/, '.mjs')}`);
  await build({
    entryPoints: [path.join(preview, name)],
    outfile: output,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/*', 'react/jsx-runtime', 'jsdom', 'html-react-parser', 'highlight.js', 'highlight.js/*'],
    loader: { '.json': 'json' },
    logLevel: 'error',
    banner: { js: "import { createRequire as __r1028Require } from 'node:module'; const require = __r1028Require(import.meta.url);" },
    plugins: [
      {
        name: 'r1028-preview-test-styles',
        setup(builder) {
          builder.onResolve({ filter: /PreviewSurface\.css$/ }, () => ({ path: path.join(preview, 'PreviewSurface.test.css.ts') }));
          builder.onResolve({ filter: /CustomHtml\.css$/ }, () => ({ path: path.join(preview, 'react-custom-html-parser.test.css.ts') }));
          builder.onResolve({ filter: /\.css$/ }, (args) =>
            fs.existsSync(path.resolve(args.resolveDir, `${args.path}.ts`)) ? undefined : { path: args.path, namespace: 'r1028-empty' }
          );
          builder.onLoad({ filter: /.*/, namespace: 'r1028-empty' }, () => ({ contents: '', loader: 'js' }));
        },
      },
    ],
  });
  // The search-dom test reads the frozen original search script relative to the repository root.
  const result = spawnSync(process.execPath, ['--test', output], { cwd: repoRoot, stdio: 'inherit' });
  if (result.status !== 0) failed += 1;
}
process.exit(failed ? 1 : 0);
