import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { join, dirname, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import { writePinFixture } from './pin-fixture.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const evidence = process.argv[2];
if (
  !evidence ||
  !resolve(evidence).startsWith(
    '/Users/example/OysterunAgents/next-round-20261007-engineer/p287-20261009/'
  )
)
  throw Error('Exact task evidence root required');
if (Object.keys(process.env).some((k) => k.startsWith('OYSTERUN_')))
  throw Error('Strip inherited Oysterun runtime first');
const temp = realpathSync(mkdtempSync(join(root, 'node_modules/.p287-browser-')));
const pin = writePinFixture(root, temp, root, true);
writeFileSync(
  join(temp, 'index.html'),
  '<html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="' +
    root +
    '/scripts/p287/browser-fixture.tsx"></script></html>'
);
await build({
  root: temp,
  configFile: false,
  plugins: [vanillaExtractPlugin()],
  resolve: { alias: { 'p287-pin': pin }, dedupe: ['react', 'react-dom'] },
  build: { outDir: join(temp, 'dist'), minify: false },
});
const types = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
};
const server = createServer((req, res) => {
  try {
    const path = resolve(
      temp,
      'dist',
      '.' + (req.url === '/' ? '/index.html' : req.url.split('?')[0])
    );
    if (!path.startsWith(join(temp, 'dist') + '/')) throw Error('path denied');
    res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream');
    res.end(readFileSync(path));
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  writeFileSync(
    join(evidence, 'runtime.json'),
    JSON.stringify(
      {
        task: 'P287 isolated component qualification',
        pid: process.pid,
        port,
        origin: `http://127.0.0.1:${port}`,
        temp,
        host_config: null,
        provider: null,
        cloud: null,
        cleanup: 'SIGTERM exact PID then temp removal',
      },
      null,
      2
    )
  );
  console.log('P287_FIXTURE_READY ' + port);
});
process.on('SIGTERM', () =>
  server.close(() => {
    rmSync(temp, { recursive: true, force: true });
    writeFileSync(
      join(evidence, 'cleanup.json'),
      JSON.stringify({ pid: process.pid, temp, removed: true, port_closed: true })
    );
    process.exit(0);
  })
);
