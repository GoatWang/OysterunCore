import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CapacitorBundleParityError,
  checkCapacitorBundleParity,
  checkCapacitorRuntimeBootstrapParity,
} from './check-routec-capacitor-bundle-parity.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const validatorPath = join(scriptDir, 'check-routec-capacitor-bundle-parity.mjs');
const temporaryRoots = [];

function fixture({ mode = 'runtime-bootstrap', withDist = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oysterun-capacitor-parity-'));
  temporaryRoots.push(root);
  const canonicalDir = join(root, 'canonical');
  const generatedDir = join(root, 'generated');
  const configPath = join(root, 'capacitor.config.json');
  mkdirSync(join(canonicalDir, 'nested'), { recursive: true });
  mkdirSync(join(generatedDir, 'nested'), { recursive: true });
  writeFileSync(join(canonicalDir, 'index.html'), '<main>Oysterun</main>\n');
  writeFileSync(join(canonicalDir, 'nested/runtime.js'), 'window.Oysterun = true;\n');
  writeFileSync(join(generatedDir, 'index.html'), '<main>Oysterun</main>\n');
  writeFileSync(join(generatedDir, 'nested/runtime.js'), 'window.Oysterun = true;\n');
  if (withDist) {
    mkdirSync(join(root, 'dist/assets'), { recursive: true });
    writeFileSync(join(root, 'dist/index.html'), '<main>Host app direct fallback</main>\n');
    writeFileSync(join(root, 'dist/assets/app.js'), 'console.log("direct");\n');
  }
  writeFileSync(
    configPath,
    `${JSON.stringify(
      mode === 'runtime-bootstrap'
        ? {
            webDir: 'capacitor-bootstrap',
            server: { allowNavigation: ['*'], cleartext: true },
          }
        : {
            webDir: 'dist',
            server: {
              allowNavigation: ['host.example'],
              cleartext: false,
              url: 'https://host.example/app',
            },
          },
      null,
      2
    )}\n`
  );
  return { root, canonicalDir, generatedDir, configPath };
}

function expectParityFailure(run, expectedCode) {
  assert.throws(run, (error) => {
    assert(error instanceof CapacitorBundleParityError);
    assert.equal(error.code, expectedCode);
    return true;
  });
}

test.after(() => {
  for (const root of temporaryRoots) {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runtime-bootstrap mode validates exact recursive parity', () => {
  const { canonicalDir, generatedDir, configPath } = fixture();
  const proof = checkCapacitorBundleParity({ canonicalDir, generatedDir, configPath });
  assert.equal(proof.status, 'passed');
  assert.equal(proof.mode, 'runtime-bootstrap');
  assert.equal(proof.parity_check, 'complete_file_set_and_sha256');
  assert.equal(proof.canonical_file_count, 2);
  assert.deepEqual(
    proof.matched_files.map((entry) => entry.path),
    ['index.html', 'nested/runtime.js']
  );
});

test('missing generated canonical file fails closed', () => {
  const { canonicalDir, generatedDir } = fixture();
  writeFileSync(join(canonicalDir, 'required.js'), 'required\n');
  expectParityFailure(
    () => checkCapacitorRuntimeBootstrapParity({ canonicalDir, generatedDir }),
    'capacitor_bundle_parity_failed'
  );
});

test('changed generated content fails closed', () => {
  const { canonicalDir, generatedDir } = fixture();
  writeFileSync(join(generatedDir, 'index.html'), '<main>Stale</main>\n');
  assert.throws(
    () => checkCapacitorRuntimeBootstrapParity({ canonicalDir, generatedDir }),
    (error) => {
      assert(error instanceof CapacitorBundleParityError);
      assert.equal(error.code, 'capacitor_bundle_parity_failed');
      assert.deepEqual(
        error.details.changed_files.map((entry) => entry.path),
        ['index.html']
      );
      return true;
    }
  );
});

test('unexpected generated-only file fails closed', () => {
  const { canonicalDir, generatedDir } = fixture();
  writeFileSync(join(generatedDir, 'stale-runtime.js'), 'stale\n');
  assert.throws(
    () => checkCapacitorRuntimeBootstrapParity({ canonicalDir, generatedDir }),
    (error) => {
      assert(error instanceof CapacitorBundleParityError);
      assert.deepEqual(error.details.unexpected_generated_only_files, ['stale-runtime.js']);
      return true;
    }
  );
});

test('known Cordova generated-only files pass', () => {
  const { canonicalDir, generatedDir } = fixture();
  writeFileSync(join(generatedDir, 'cordova.js'), 'cordova\n');
  writeFileSync(join(generatedDir, 'cordova_plugins.js'), 'plugins\n');
  const proof = checkCapacitorRuntimeBootstrapParity({ canonicalDir, generatedDir });
  assert.deepEqual(proof.generated_only_files, ['cordova.js', 'cordova_plugins.js']);
});

test('missing and non-directory parity inputs fail closed', () => {
  const { root, canonicalDir, generatedDir } = fixture();
  expectParityFailure(
    () =>
      checkCapacitorRuntimeBootstrapParity({
        canonicalDir: join(root, 'missing'),
        generatedDir,
      }),
    'canonical_directory_unreadable'
  );
  const filePath = join(root, 'not-a-directory');
  writeFileSync(filePath, 'file\n');
  expectParityFailure(
    () =>
      checkCapacitorRuntimeBootstrapParity({
        canonicalDir,
        generatedDir: filePath,
      }),
    'generated_path_not_directory'
  );
});

test('host-app-direct passes without a local dist directory', () => {
  const { canonicalDir, generatedDir, configPath } = fixture({
    mode: 'host-app-direct',
  });
  writeFileSync(join(generatedDir, 'index.html'), '<main>stale fallback is unused</main>\n');
  const proof = checkCapacitorBundleParity({ canonicalDir, generatedDir, configPath });
  assert.equal(proof.status, 'passed');
  assert.equal(proof.mode, 'host-app-direct');
  assert.equal(proof.execution_source, 'server.url');
  assert.equal(proof.parity_check, 'not_applicable_remote_server_url');
  assert.equal(proof.server_url, 'https://host.example/app');
});

test('host-app-direct passes with a local dist directory', () => {
  const { canonicalDir, generatedDir, configPath } = fixture({
    mode: 'host-app-direct',
    withDist: true,
  });
  writeFileSync(join(generatedDir, 'index.html'), '<main>copied dist fallback</main>\n');
  const proof = checkCapacitorBundleParity({ canonicalDir, generatedDir, configPath });
  assert.equal(proof.status, 'passed');
  assert.equal(proof.mode, 'host-app-direct');
});

test('generated config fails closed for malformed or unsupported modes', () => {
  const { root, canonicalDir, generatedDir, configPath } = fixture();
  expectParityFailure(
    () =>
      checkCapacitorBundleParity({
        canonicalDir,
        generatedDir,
        configPath: join(root, 'missing-config.json'),
      }),
    'generated_config_unreadable'
  );

  writeFileSync(configPath, '{not-json\n');
  expectParityFailure(
    () => checkCapacitorBundleParity({ canonicalDir, generatedDir, configPath }),
    'generated_config_unreadable'
  );

  writeFileSync(
    configPath,
    `${JSON.stringify({
      webDir: 'capacitor-bootstrap',
      server: { url: 'https://host.example' },
    })}\n`
  );
  expectParityFailure(
    () => checkCapacitorBundleParity({ canonicalDir, generatedDir, configPath }),
    'generated_config_mode_unsupported'
  );

  writeFileSync(
    configPath,
    `${JSON.stringify({ webDir: 'dist', server: { url: 'file:///tmp/app' } })}\n`
  );
  expectParityFailure(
    () => checkCapacitorBundleParity({ canonicalDir, generatedDir, configPath }),
    'host_app_direct_server_url_invalid'
  );
});

test('CLI rejects malformed invocation', () => {
  const result = spawnSync(process.execPath, [validatorPath, '--config-path'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid_arguments/);
  assert.match(result.stderr, /--config-path requires a path/);
});
