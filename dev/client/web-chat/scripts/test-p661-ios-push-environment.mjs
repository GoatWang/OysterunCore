import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

// P661 (proposal 20261123_15): OysterunCoreBeta ships both as an Xcode development
// build (sandbox APNs) and a TestFlight build (production APNs). A new App
// reports the environment it was signed for through the native OysterunAppBuild
// plugin; an App without that plugin keeps the bundle rule. The real
// OysterunHostClient runs; only Capacitor, the device check, the Host transport
// and notification feed, and the Host/Cloud requests are faked.
const require = createRequire(new URL('../package.json', import.meta.url));
const esbuild = require('esbuild');
const webChat = new URL('..', import.meta.url).pathname;
const src = new URL('../src/', import.meta.url).pathname;

const nativeStubPlugin = {
  name: 'p661-native-stubs',
  setup(builder) {
    builder.onResolve({ filter: /^@capacitor\/(app|core)$|\/device\/OysterunDevice$|\/managed-host-browser\.mjs$|\/host-notification-feed\.mjs$/ }, (args) => ({
      path: args.path,
      namespace: 'p661-stub',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'p661-stub' }, (args) => {
      if (args.path === '@capacitor/app') {
        return {
          contents: 'export const App = { getInfo: async () => ({ id: globalThis.__p661.bundleId }) };',
          loader: 'js',
        };
      }
      if (args.path === '@capacitor/core') {
        return {
          contents:
            'export const Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios", isPluginAvailable: (n) => globalThis.window.Capacitor.isPluginAvailable(n) };',
          loader: 'js',
        };
      }
      if (args.path.endsWith('host-notification-feed.mjs')) {
        return {
          contents: [
            'export const createHostNotificationFeedController = () => ({',
            '  connect() {}, disconnect() {}, handleManagedHostStatus() {}, resume() {}, close() {},',
            '  status: () => ({ enabled: false, closed: true }),',
            '});',
          ].join('\n'),
          loader: 'js',
        };
      }
      if (args.path.endsWith('managed-host-browser.mjs')) {
        // The Host transport is not under test: a Host request is a plain fetch.
        return {
          contents: [
            'export const configureManagedHostTicketProvider = () => {};',
            'export const getManagedHostConnectionStatus = () => ({ state: "connected" });',
            'export const managedBlobUpload = async () => { throw new Error("not used"); };',
            'export const managedHostFetch = (path, init) => globalThis.window.fetch(path, init);',
            'export const subscribeManagedHostConnectionStatus = () => () => {};',
            'export const waitForManagedHostAvailability = async () => {};',
          ].join('\n'),
          loader: 'js',
        };
      }
      return {
        contents: 'export const isOysterunIOSApp = () => true;',
        loader: 'js',
      };
    });
  },
};

const built = await esbuild.build({
  stdin: {
    contents: `export { resolveOysterunIOSPushRegistrationIdentity, registerOysterunPushToken } from '${src}oysterun/OysterunHostClient.ts';`,
    resolveDir: webChat,
    loader: 'ts',
  },
  bundle: true,
  platform: 'neutral',
  mainFields: ['module', 'main'],
  format: 'esm',
  write: false,
  logLevel: 'silent',
  plugins: [nativeStubPlugin],
});

const storage = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
};

const cloudRegisters = [];
const nativeCalls = [];
// Each case sets the bundle and what the native OysterunAppBuild plugin does.
globalThis.__p661 = { bundleId: 'com.example.oysteruncore.beta', buildPlugin: null };
const windowStub = {
  location: new URL('https://host.example.test/app/'),
  localStorage: storage(),
  sessionStorage: storage(),
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  setTimeout,
  clearTimeout,
  Capacitor: {
    Plugins: {
      OysterunAppAttest: {
        attest: async () => {
          throw new Error('the test App already has a Cloud installation identity');
        },
        loadIdentity: async () => ({
          identity: JSON.stringify({ installation_id: 'inst-p661', installation_credential: 'cred-p661' }),
        }),
        saveIdentity: async () => ({}),
      },
    },
    isNativePlatform: () => true,
    getPlatform: () => 'ios',
    isPluginAvailable: (name) => name !== 'OysterunAppBuild' || globalThis.__p661.buildPlugin !== null,
    nativePromise: async (plugin, method, options) => {
      nativeCalls.push(`${plugin}.${method}`);
      if (plugin === 'OysterunAppBuild' && method === 'getBuildInfo') {
        return globalThis.__p661.buildPlugin();
      }
      throw new Error(`unexpected native call ${plugin}.${method}`);
    },
  },
};
globalThis.window = windowStub;
globalThis.document = {
  visibilityState: 'visible',
  hidden: false,
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.localStorage = windowStub.localStorage;
globalThis.sessionStorage = windowStub.sessionStorage;
const fakeFetch = async (input, init = {}) => {
  const url = new URL(String(input), windowStub.location.href);
  const json = (body) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.pathname.endsWith('/api/push/register')) {
    cloudRegisters.push(JSON.parse(init.body));
    return json({ status: 'registered' });
  }
  if (url.pathname.endsWith('/devices/push/status')) {
    return json({
      config: {
        enabled: true,
        cloud_delivery: true,
        host_id: 'host-p661',
        cloud_api_url: 'https://cloud.example.test',
        cloud_api_stage: 'prod',
      },
    });
  }
  if (url.pathname.endsWith('/api/host-installations')) return json([{ host_id: 'host-p661', status: 'paired' }]);
  throw new Error(`unexpected fetch ${url.href}`);
};

globalThis.fetch = fakeFetch;
windowStub.fetch = fakeFetch;

const client = await import(
  `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`
);

const useBuild = ({ bundleId, buildPlugin }) => {
  globalThis.__p661.bundleId = bundleId;
  globalThis.__p661.buildPlugin = buildPlugin;
  nativeCalls.length = 0;
};

test('new TestFlight OysterunCoreBeta reports production from the native build', async () => {
  useBuild({ bundleId: 'com.example.oysteruncore.beta', buildPlugin: async () => ({ apsEnvironment: 'production' }) });
  assert.deepEqual(await client.resolveOysterunIOSPushRegistrationIdentity(), {
    topic: 'com.example.oysteruncore.beta',
    environment: 'production',
  });
  assert.deepEqual(nativeCalls, ['OysterunAppBuild.getBuildInfo']);
});

test('new Xcode OysterunCoreBeta reports sandbox from the native build', async () => {
  useBuild({ bundleId: 'com.example.oysteruncore.beta', buildPlugin: async () => ({ apsEnvironment: 'development' }) });
  assert.deepEqual(await client.resolveOysterunIOSPushRegistrationIdentity(), {
    topic: 'com.example.oysteruncore.beta',
    environment: 'sandbox',
  });
});

test('old Apps without the plugin keep the bundle rule', async () => {
  for (const [bundleId, environment] of [
    ['com.example.oysteruncore', 'production'],
    ['com.example.oysteruncore.beta', 'sandbox'],
    ['com.example.oysteruncore.dev', 'sandbox'],
  ]) {
    useBuild({ bundleId, buildPlugin: null });
    assert.deepEqual(await client.resolveOysterunIOSPushRegistrationIdentity(), { topic: bundleId, environment });
    assert.deepEqual(nativeCalls, []);
  }
});

test('an invalid native value is rejected, not guessed', async () => {
  useBuild({ bundleId: 'com.example.oysteruncore.beta', buildPlugin: async () => ({ apsEnvironment: 'staging' }) });
  await assert.rejects(client.resolveOysterunIOSPushRegistrationIdentity(), /Unexpected native APNs environment: staging/);
  useBuild({ bundleId: 'com.example.oysteruncore.beta', buildPlugin: async () => ({}) });
  await assert.rejects(client.resolveOysterunIOSPushRegistrationIdentity(), /Unexpected native APNs environment: undefined/);
  useBuild({
    bundleId: 'com.example.oysteruncore.beta',
    buildPlugin: async () => {
      throw new Error('OysterunAPSEnvironment is missing or invalid in Info.plist.');
    },
  });
  await assert.rejects(client.resolveOysterunIOSPushRegistrationIdentity(), /missing or invalid in Info\.plist/);
});

test('the Cloud push registration sends the environment the build reports', async () => {
  for (const [buildPlugin, environment] of [
    [async () => ({ apsEnvironment: 'production' }), 'production'],
    [async () => ({ apsEnvironment: 'development' }), 'sandbox'],
    [null, 'sandbox'],
  ]) {
    useBuild({ bundleId: 'com.example.oysteruncore.beta', buildPlugin });
    cloudRegisters.length = 0;
    await client.registerOysterunPushToken({ apns_token: 'a'.repeat(64), permission_state: 'authorized' });
    assert.equal(cloudRegisters.length, 1);
    assert.equal(cloudRegisters[0].host_id, 'host-p661');
    assert.equal(cloudRegisters[0].topic, 'com.example.oysteruncore.beta');
    assert.equal(cloudRegisters[0].environment, environment);
  }
});
