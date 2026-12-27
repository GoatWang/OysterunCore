import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const webChat = path.resolve(import.meta.dirname, '..');
const packageRoot = path.resolve(webChat, '../../..');
const outputRoot = mkdtempSync(path.join(tmpdir(), 'oysterun-component-tests-'));
symlinkSync(path.join(webChat, 'node_modules'), path.join(outputRoot, 'node_modules'), 'dir');
const entries = [
  'src/app/components/editor/autocomplete/AutocompleteMenu.escape.test.tsx',
  'src/app/hooks/useFileDrop.dom.test.tsx',
  'src/app/features/room/CommandAutocomplete.component.test.tsx',
  'src/app/features/room/routeCWebsitePopup.test.ts',
  'src/oysterun/OysterunBackgroundWorkPanel.component.test.tsx',
  'src/oysterun/OysterunOverlay.component.test.tsx',
  'src/oysterun/OysterunReferenceComposer.test.tsx',
  'src/oysterun/OysterunShellNotice.component.test.tsx',
  'src/oysterun/OysterunShortcutPalette.component.test.tsx',
  'src/oysterun/p553-accessibility.test.ts',
  'src/oysterun/explorer/ExplorerView.component.test.tsx',
  'src/oysterun/explorer/model.test.ts',
  'src/oysterun/preview/PreviewSurface.code-dom.test.tsx',
  'src/oysterun/preview/PreviewSurface.component.test.tsx',
  'src/oysterun/preview/PreviewSurface.pdf-dom.test.tsx',
  'src/oysterun/preview/PreviewSurface.search-dom.test.tsx',
  'src/oysterun/preview/PreviewSurface.session-search.test.tsx',
  'src/oysterun/preview/model.test.ts',
  'src/oysterun/preview/react-custom-html-parser.test.tsx',
  'src/oysterun/surfaces/explorer/ExplorerSurfaces.component.test.tsx',
  'src/oysterun/surfaces/loop/LoopSurface.component.test.tsx',
  'src/oysterun/surfaces/mail/MailSurface.component.test.tsx',
  'src/oysterun/surfaces/profile/ProfileModelSwitchFields.component.test.tsx',
  'src/oysterun/surfaces/profile/ProfileSurface.component.test.tsx',
  'src/oysterun/surfaces/settings/ManagedCustomAddress.component.test.tsx',
  'src/oysterun/surfaces/usage/MachineStats.component.test.tsx',
  'src/oysterun/surfaces/settings/OysterunSkillsSection.component.test.tsx',
  'src/oysterun/surfaces/standalone/OriginalStandaloneChrome.component.test.tsx',
  'src/oysterun/surfaces/standalone/StandaloneSurface.component.test.tsx',
  'src/oysterun/OysterunCompleteMessageNotification.runtime.test.ts',
  'src/oysterun/OysterunAndroidPushRuntime.test.tsx',
];

const testBoundaryPlugin = {
  name: 'oysterun-component-test-boundary',
  setup(builder) {
    // P699-B portals OysterunOverlay to document.body; react-test-renderer cannot mount a DOM
    // portal, so pages rendered with it get the pass-through stand-in. The overlay's own test
    // renders with react-dom and keeps the real portal.
    const overlayOwnTest = String(builder.initialOptions.entryPoints?.[0] ?? '').endsWith(
      'OysterunOverlay.component.test.tsx'
    );
    builder.onResolve({ filter: /^react-dom$/ }, (args) => {
      const overlay = args.importer.endsWith('OysterunOverlay.tsx') && !overlayOwnTest;
      if (!args.importer.includes('OysterunShortcutPalette') && !overlay) return undefined;
      return { path: path.join(webChat, 'src/oysterun/OysterunShortcutPalette.test-support.tsx') };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer.endsWith('CommandAutocomplete.tsx')) return undefined;
      // P641: the real Skill slash-command module (it needs only slate).
      if (
        args.path === 'react' ||
        args.path === 'slate' ||
        args.path.endsWith('OysterunComposerInsertion') ||
        args.path.endsWith('OysterunSkillSlashCommand')
      )
        return undefined;
      return { path: path.join(webChat, 'src/app/features/room/CommandAutocomplete.test-support.tsx') };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!/(?:ExplorerSurface|StandaloneBrowseSurfaces|FolderSessionsEntry)\.[tj]sx?$/.test(args.importer)) return undefined;
      if (!/(?:OysterunHostClient|OysterunShellNotice|SessionSurfaceStatus|ExplorerHostAdapter)$/.test(args.path)) return undefined;
      return { path: path.join(webChat, 'src/oysterun/surfaces/explorer/ExplorerSurfaces.test-support.tsx') };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer.endsWith('LoopSurface.tsx')) return undefined;
      if (!/(?:OysterunHostClient|OysterunShellNotice|SessionSurfaceStatus|useOysterunSettingsResync)$/.test(args.path)) return undefined;
      return { path: path.join(webChat, 'src/oysterun/surfaces/loop/LoopSurface.test-support.tsx') };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer.endsWith('ProfileSurface.tsx')) return undefined;
      if (!/(?:OysterunHostClient|OysterunShellNotice|SessionSurfaceStatus|useOysterunSettingsResync)$/.test(args.path)) return undefined;
      return { path: path.join(webChat, 'src/oysterun/surfaces/profile/ProfileSurface.test-support.tsx') };
    });
    // P516/P534: the Profile model fields and the shared picker read the Host through these.
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!/(?:ProfileModelSwitchFields|OysterunModelSwitchChip)\.tsx$/.test(args.importer)) return undefined;
      if (!/(?:OysterunHostClient|OysterunShellNotice|useOysterunSettingsResync)$/.test(args.path)) return undefined;
      return { path: path.join(webChat, 'src/oysterun/surfaces/profile/ProfileModelSwitchFields.test-support.tsx') };
    });
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer.endsWith('ManagedCustomAddress.tsx')) return undefined;
      if (!/(?:OysterunHostClient|OysterunDevice|OysterunShellNotice)$/.test(args.path)) return undefined;
      return { path: path.join(webChat, 'src/oysterun/surfaces/settings/ManagedCustomAddress.test-support.tsx') };
    });
    // P218: the notification module's runtime, Capacitor, Host-client, renderer and predicate imports.
    builder.onResolve({ filter: /.*/ }, (args) => {
      if (!args.importer.endsWith('OysterunCompleteMessageNotification.ts')) return undefined;
      if (!/(?:\.\/OysterunNotificationRuntime|@capacitor\/local-notifications|\.\/OysterunHostClient|\.\/OysterunSemanticRenderer|\.\/OysterunCompleteMessageNotificationPredicate)$/.test(args.path)) return undefined;
      return { path: path.join(webChat, 'src/oysterun/OysterunCompleteMessageNotification.test-support.ts') };
    });
    builder.onResolve({ filter: /PreviewSurface\.css$/ }, () => ({
      path: path.join(webChat, 'src/oysterun/preview/PreviewSurface.test.css.ts'),
    }));
    builder.onResolve({ filter: /CustomHtml\.css$/ }, () => ({
      path: path.join(webChat, 'src/oysterun/preview/react-custom-html-parser.test.css.ts'),
    }));
    builder.onResolve({ filter: /\.(png|svg)$/ }, (args) => ({
      path: path.basename(args.path),
      namespace: 'test-asset',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'test-asset' }, (args) => ({
      contents: `export default ${JSON.stringify(`/assets/${args.path}`)};`,
      loader: 'js',
    }));
  },
};

try {
  for (const [index, entry] of entries.entries()) {
    const output = path.join(outputRoot, `${String(index).padStart(2, '0')}.mjs`);
    await build({
      entryPoints: [path.join(webChat, entry)],
      outfile: output,
      bundle: true,
      external: ['@vanilla-extract/*', 'jsdom'],
      format: 'esm',
      platform: 'node',
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      sourcemap: 'inline',
      plugins: [testBoundaryPlugin],
    });
    execFileSync(process.execPath, [
      '--import',
      path.join(webChat, 'scripts/component-test-env.mjs'),
      '--test',
      '--test-force-exit',
      output,
    ], {
      cwd: packageRoot,
      stdio: 'inherit',
    });
  }
} finally {
  rmSync(outputRoot, { recursive: true, force: true });
}
