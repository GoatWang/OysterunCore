import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { build } from 'esbuild';
import { webkit } from 'playwright';

// P837 Group C (C-00..C-06):
// Real Playwright WebKit (JavaScriptCore, 390x844 mobile touch scale 3) performance,
// scaling, dense-symbol anti-regression, and 80-message RenderBody hot-swap suite.
//
// Usage:
//   node dev/client/web-chat/scripts/test-markdown-url-guard-webkit.mjs
//   node dev/client/web-chat/scripts/test-markdown-url-guard-webkit.mjs --single-launch
//   node dev/client/web-chat/scripts/test-markdown-url-guard-webkit.mjs --launches=3 --json-out=/path/to/report.json

const args = process.argv.slice(2);
let launches = 3;
let jsonOutPath = process.env.P837_WEBKIT_JSON_OUT || null;
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--single-launch') {
    launches = 1;
  } else if (arg.startsWith('--launches=')) {
    launches = Number(arg.slice('--launches='.length));
  } else if (arg === '--launches' && args[i + 1]) {
    launches = Number(args[i + 1]);
    i += 1;
  } else if (arg.startsWith('--json-out=')) {
    jsonOutPath = arg.slice('--json-out='.length);
  } else if (arg === '--json-out' && args[i + 1]) {
    jsonOutPath = args[i + 1];
    i += 1;
  }
}
if (!Number.isInteger(launches) || launches < 1) {
  throw new Error(`Invalid --launches value: ${launches}`);
}

const webChatRoot = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(webChatRoot, '../../..');
const pkgJson = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const rulesFilePath = path.join(webChatRoot, 'src/app/plugins/markdown/inline/rules.ts');
const utilsFilePath = path.join(webChatRoot, 'src/app/plugins/markdown/utils.ts');

// ============================================================================
// Independent immutable pre-fix baseline sources (V-05: NEVER imports candidate)
// ============================================================================
const BASELINE_RULES_TS = `
import { InlineMDRule } from './type';

const MIN_ANY = '(.+?)';
const URL_NEG_LB = '(?<!(https?|ftp|mailto|magnet):\\\\/\\\\/\\\\S*)';
const ESC_NEG_LB = '(?<!\\\\\\\\)';

const BOLD_MD_1 = '**';
const BOLD_PREFIX_1 = \`\${ESC_NEG_LB}\\\\*{2}\`;
const BOLD_NEG_LA_1 = '(?!\\\\*)';
const BOLD_REG_1 = new RegExp(
  \`\${URL_NEG_LB}\${BOLD_PREFIX_1}\${MIN_ANY}\${BOLD_PREFIX_1}\${BOLD_NEG_LA_1}\`
);
export const BoldRule: InlineMDRule = {
  match: (text) => text.match(BOLD_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return \`<strong data-md="\${BOLD_MD_1}">\${parse(g2)}</strong>\`;
  },
};

const ITALIC_MD_1 = '*';
const ITALIC_PREFIX_1 = \`\${ESC_NEG_LB}\\\\*\`;
const ITALIC_NEG_LA_1 = '(?!\\\\*)';
const ITALIC_REG_1 = new RegExp(
  \`\${URL_NEG_LB}\${ITALIC_PREFIX_1}\${MIN_ANY}\${ITALIC_PREFIX_1}\${ITALIC_NEG_LA_1}\`
);
export const ItalicRule1: InlineMDRule = {
  match: (text) => text.match(ITALIC_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return \`<i data-md="\${ITALIC_MD_1}">\${parse(g2)}</i>\`;
  },
};

const UNDERSCORE_WHITESPACE = /\\s/u;
const UNDERSCORE_PUNCTUATION = /[\\p{P}\\p{S}\\uE000\\uE001]/u;
const URL_BEFORE_REG = /(?:https?|ftp|mailto|magnet):\\/\\/\\S*$/;

type UnderscoreRun = { start: number; length: number; canOpen: boolean; canClose: boolean };

const underscoreRuns = (text: string): UnderscoreRun[] => {
  const runs: UnderscoreRun[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '_') {
      i += 1;
      continue;
    }
    const start = i;
    while (text[i] === '_') i += 1;
    const before = start > 0 ? text[start - 1] : '';
    const after = i < text.length ? text[i] : '';
    const beforeSpace = before === '' || UNDERSCORE_WHITESPACE.test(before);
    const afterSpace = after === '' || UNDERSCORE_WHITESPACE.test(after);
    const beforePunct = before !== '' && UNDERSCORE_PUNCTUATION.test(before);
    const afterPunct = after !== '' && UNDERSCORE_PUNCTUATION.test(after);
    const leftFlanking = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
    const rightFlanking = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
    const escaped = before === '\\\\';
    runs.push({
      start,
      length: i - start,
      canOpen: !escaped && leftFlanking && (!rightFlanking || beforePunct),
      canClose: !escaped && rightFlanking && (!leftFlanking || afterPunct),
    });
  }
  return runs;
};

const matchUnderscoreEmphasis = (text: string, size: number): RegExpMatchArray | null => {
  const runs = underscoreRuns(text);
  for (let o = 0; o < runs.length; o += 1) {
    const opener = runs[o];
    if (opener.length === size && opener.canOpen && !URL_BEFORE_REG.test(text.slice(0, opener.start))) {
      const contentStart = opener.start + size;
      const closer = runs.slice(o + 1).find((run) => run.length === size && run.canClose && run.start > contentStart);
      if (closer) {
        const full = text.slice(opener.start, closer.start + size);
        const match = [full, undefined, text.slice(contentStart, closer.start)] as unknown as RegExpMatchArray;
        match.index = opener.start;
        match.input = text;
        return match;
      }
    }
  }
  return null;
};

const ITALIC_MD_2 = '_';
export const ItalicRule2: InlineMDRule = {
  match: (text) => matchUnderscoreEmphasis(text, 1),
  html: (parse, match) => {
    const [, , g2] = match;
    return \`<i data-md="\${ITALIC_MD_2}">\${parse(g2)}</i>\`;
  },
};

const UNDERLINE_MD_1 = '__';
export const UnderlineRule: InlineMDRule = {
  match: (text) => matchUnderscoreEmphasis(text, 2),
  html: (parse, match) => {
    const [, , g2] = match;
    return \`<u data-md="\${UNDERLINE_MD_1}">\${parse(g2)}</u>\`;
  },
};

const STRIKE_MD_1 = '~~';
const STRIKE_PREFIX_1 = \`\${ESC_NEG_LB}~{2}\`;
const STRIKE_NEG_LA_1 = '(?!~)';
const STRIKE_REG_1 = new RegExp(
  \`\${URL_NEG_LB}\${STRIKE_PREFIX_1}\${MIN_ANY}\${STRIKE_PREFIX_1}\${STRIKE_NEG_LA_1}\`
);
export const StrikeRule: InlineMDRule = {
  match: (text) => text.match(STRIKE_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return \`<s data-md="\${STRIKE_MD_1}">\${parse(g2)}</s>\`;
  },
};

const CODE_MD_1 = '\`';
const CODE_REG_1 = /(?<!\\\\)(?<!\\x60)\\x60(?!\\x60)([^\\x60\\n]+?)(?<!\\\\)(?<!\\x60)\\x60(?!\\x60)/g;
const URL_CODE_GUARD_REG = /(?:https?|ftp|mailto|magnet):\\/\\/\\S*$/;
const matchCodeSpan = (text: string): RegExpExecArray | null => {
  CODE_REG_1.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CODE_REG_1.exec(text)) !== null) {
    const beforeMatch = text.slice(0, match.index);
    if (!URL_CODE_GUARD_REG.test(beforeMatch)) return match;
    if (match[0].length === 0) CODE_REG_1.lastIndex += 1;
  }
  return null;
};
export const CodeRule: InlineMDRule = {
  match: matchCodeSpan,
  html: (parse, match) => {
    const [, g1] = match;
    return \`<code data-md="\${CODE_MD_1}">\${g1}</code>\`;
  },
};

const SPOILER_MD_1 = '||';
const SPOILER_PREFIX_1 = \`\${ESC_NEG_LB}\\\\|{2}\`;
const SPOILER_NEG_LA_1 = '(?!\\\\|)';
const SPOILER_REG_1 = new RegExp(
  \`\${URL_NEG_LB}\${SPOILER_PREFIX_1}\${MIN_ANY}\${SPOILER_PREFIX_1}\${SPOILER_NEG_LA_1}\`
);
export const SpoilerRule: InlineMDRule = {
  match: (text) => text.match(SPOILER_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return \`<span data-md="\${SPOILER_MD_1}" data-mx-spoiler>\${parse(g2)}</span>\`;
  },
};

const LINK_ALT = \`\\\\[\${MIN_ANY}\\\\]\`;
const LINK_TARGET_PREFIX = \`(?:https?:\\\\/\\\\/|\\\\/sites\\\\/|\\\\/app\\\\/|\\\\/dev\\\\/fs\\\\/)\`;
const LINK_URL = \`\\\\((\${LINK_TARGET_PREFIX}.+?)\\\\)\`;
const IMAGE_REG_1 = new RegExp(\`!\${LINK_ALT}\${LINK_URL}\`);
export const ImageRule: InlineMDRule = {
  match: (text) => text.match(IMAGE_REG_1),
  html: (_parse, match) => {
    const [, alt, src] = match;
    return \`<img alt="\${alt}" src="\${src}">\`;
  },
};

const LINK_REG_1 = new RegExp(\`\${LINK_ALT}\${LINK_URL}\`);
export const LinkRule: InlineMDRule = {
  match: (text) => text.match(LINK_REG_1),
  html: (parse, match) => {
    const [, g1, g2] = match;
    return \`<a data-md href="\${g2}">\${parse(g1)}</a>\`;
  },
};

export const INLINE_SEQUENCE_SET = '[*_~\`|]';
export const CAP_INLINE_SEQ = \`\${URL_NEG_LB}\${INLINE_SEQUENCE_SET}\`;
const ESC_SEQ_1 = \`\\\\\\\\(\${INLINE_SEQUENCE_SET})\`;
const ESC_REG_1 = new RegExp(\`\${URL_NEG_LB}\${ESC_SEQ_1}\`);
export const EscapeRule: InlineMDRule = {
  match: (text) => text.match(ESC_REG_1),
  html: (parse, match) => {
    const [, , g2] = match;
    return g2;
  },
};
`;

const BASELINE_UTILS_TS = `
import { findAndReplace } from '../../utils/findAndReplace';
import { ESC_BLOCK_SEQ, UN_ESC_BLOCK_SEQ } from './block/rules';
import { EscapeRule, CAP_INLINE_SEQ } from './inline/rules';
import { runInlineRule } from './inline/runner';
import { replaceMatch } from './internal';

export const unescapeMarkdownInlineSequences = (text: string): string =>
  runInlineRule(text, EscapeRule, (t) => {
    if (t === '') return t;
    return unescapeMarkdownInlineSequences(t);
  }) ?? text;

export const escapeMarkdownInlineSequences = (text: string): string => {
  const regex = new RegExp(\`(\${CAP_INLINE_SEQ})\`, 'g');
  const parts = findAndReplace(
    text,
    regex,
    (match) => {
      const [, g1] = match;
      return \`\\\\\${g1}\`;
    },
    (t) => t
  );
  return parts.join('');
};

export const unescapeMarkdownBlockSequences = (
  text: string,
  processPart: (text: string) => string
): string => {
  const match = text.match(ESC_BLOCK_SEQ);
  if (!match) return processPart(text);
  const [, g1] = match;
  return replaceMatch(text, match, g1, (t) => [processPart(t)]).join('');
};

export const escapeMarkdownBlockSequences = (
  text: string,
  processPart: (text: string) => string
): string => {
  const match = text.match(UN_ESC_BLOCK_SEQ);
  if (!match) return processPart(text);
  const [, g1] = match;
  return replaceMatch(text, match, \`\\\\\${g1}\`, (t) => [processPart(t)]).join('');
};
`;

// Lightweight vanilla-extract CSS stub plugin so esbuild bundles RenderBody.tsx + React 18 cleanly for WebKit.
function createVanillaExtractStubPlugin() {
  return {
    name: 'p837-css-ts-stub',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.css\.ts$/ }, (args) => {
        const src = readFileSync(args.path, 'utf8');
        const lines = [];
        const exportMatches = [...src.matchAll(/export\s+const\s+([A-Za-z0-9_$]+)\s*=\s*([^;\n]+)/g)];
        for (const [, name, rhs] of exportMatches) {
          if (/^\s*recipe\s*\(/.test(rhs)) {
            lines.push(`export const ${name} = () => '';`);
          } else if (/^\s*\d+\s*$/.test(rhs.trim())) {
            lines.push(`export const ${name} = ${rhs.trim()};`);
          } else {
            lines.push(`export const ${name} = '';`);
          }
        }
        return { contents: lines.join('\n') || 'export {};', loader: 'ts' };
      });
      pluginBuild.onLoad({ filter: /\.css$/ }, () => ({
        contents: 'export default {};',
        loader: 'js',
      }));
    },
  };
}

function createHarnessEntrySource(globalName) {
  return `
import { Buffer } from 'buffer';
if (typeof (globalThis as any).Buffer === 'undefined') {
  (globalThis as any).Buffer = Buffer;
}
import React, { useState, useImperativeHandle, forwardRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  BoldRule,
  ItalicRule1,
  StrikeRule,
  SpoilerRule,
  EscapeRule,
  CAP_INLINE_SEQ,
} from '${path.join(webChatRoot, 'src/app/plugins/markdown/inline/rules.ts')}';
import { parseInlineMD } from '${path.join(webChatRoot, 'src/app/plugins/markdown/inline/parser.ts')}';
import { parseBlockMD } from '${path.join(webChatRoot, 'src/app/plugins/markdown/block/parser.ts')}';
import {
  escapeMarkdownInlineSequences,
  unescapeMarkdownInlineSequences,
} from '${path.join(webChatRoot, 'src/app/plugins/markdown/utils.ts')}';
import { RenderBody } from '${path.join(webChatRoot, 'src/app/components/message/RenderBody.tsx')}';
import {
  getReactCustomHtmlParser,
  LINKIFY_OPTS,
} from '${path.join(webChatRoot, 'src/app/plugins/react-custom-html-parser.tsx')}';

const mx = {
  getRoom: () => undefined,
  getUserId: () => '@owner:webkit.test',
};

const MessageList = forwardRef(function MessageList({ initialMessages }, ref) {
  const [messages, setMessages] = useState(initialMessages);
  const parserOptions = getReactCustomHtmlParser(mx, '!room:webkit.test', { linkifyOpts: LINKIFY_OPTS });
  useImperativeHandle(ref, () => ({
    swap(nextMessages) {
      flushSync(() => {
        setMessages(nextMessages);
      });
    },
  }));
  return React.createElement(
    'div',
    { 'data-testid': 'message-list' },
    messages.map((msg) =>
      React.createElement(
        'article',
        { key: msg.key, 'data-msg-key': msg.key },
        React.createElement(RenderBody, {
          body: msg.body,
          oysterunLinkAnnotations: msg.annotations,
          oysterunSourceEventId: msg.eventId,
          htmlReactParserOptions: parserOptions,
          linkifyOpts: LINKIFY_OPTS,
        })
      )
    )
  );
});

(window as any)['${globalName}'] = {
  BoldRule,
  ItalicRule1,
  StrikeRule,
  SpoilerRule,
  EscapeRule,
  CAP_INLINE_SEQ,
  parseInlineMD,
  parseBlockMD,
  escapeMarkdownInlineSequences,
  unescapeMarkdownInlineSequences,
  mountMessageList(container, initialMessages) {
    const root = createRoot(container);
    const ref = React.createRef();
    flushSync(() => {
      root.render(React.createElement(MessageList, { ref, initialMessages }));
    });
    return {
      swap(nextMessages) {
        ref.current.swap(nextMessages);
      },
      unmount() {
        flushSync(() => {
          root.unmount();
        });
      },
    };
  },
};
`;
}

async function compileBrowserBundles(workDir) {
  const baselineEntry = path.join(workDir, 'entry-baseline.tsx');
  const candidateEntry = path.join(workDir, 'entry-candidate.tsx');
  writeFileSync(baselineEntry, createHarnessEntrySource('__P837_BASELINE__'));
  writeFileSync(candidateEntry, createHarnessEntrySource('__P837_CANDIDATE__'));

  const commonOptions = {
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['safari16'],
    jsx: 'automatic',
    nodePaths: [path.join(webChatRoot, 'node_modules'), path.join(repoRoot, 'node_modules')],
    define: {
      global: 'globalThis',
      'process.env.NODE_ENV': '"production"',
    },
    banner: {
      js: 'var process = globalThis.process || { env: { NODE_ENV: "production" }, nextTick: (fn) => Promise.resolve().then(fn) };',
    },
    logLevel: 'silent',
  };

  const baselineSwapPlugin = {
    name: 'p837-baseline-swap',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /plugins\/markdown\/inline\/rules\.ts$/ }, (a) => {
        if (path.resolve(a.path) === path.resolve(rulesFilePath)) {
          return { contents: BASELINE_RULES_TS, loader: 'ts', resolveDir: path.dirname(rulesFilePath) };
        }
        return null;
      });
      pluginBuild.onLoad({ filter: /plugins\/markdown\/utils\.ts$/ }, (a) => {
        if (path.resolve(a.path) === path.resolve(utilsFilePath)) {
          return { contents: BASELINE_UTILS_TS, loader: 'ts', resolveDir: path.dirname(utilsFilePath) };
        }
        return null;
      });
    },
  };

  const baselineOut = path.join(workDir, 'baseline.bundle.js');
  const candidateOut = path.join(workDir, 'candidate.bundle.js');

  await build({
    ...commonOptions,
    entryPoints: [baselineEntry],
    outfile: baselineOut,
    plugins: [baselineSwapPlugin, createVanillaExtractStubPlugin()],
  });
  await build({
    ...commonOptions,
    entryPoints: [candidateEntry],
    outfile: candidateOut,
    plugins: [createVanillaExtractStubPlugin()],
  });

  return {
    baselineBundle: readFileSync(baselineOut, 'utf8'),
    candidateBundle: readFileSync(candidateOut, 'utf8'),
    baselineSha256: createHash('sha256').update(BASELINE_RULES_TS + BASELINE_UTILS_TS).digest('hex').slice(0, 12),
    candidateSha256: createHash('sha256')
      .update(readFileSync(rulesFilePath, 'utf8') + readFileSync(utilsFilePath, 'utf8'))
      .digest('hex')
      .slice(0, 12),
  };
}

function startHarnessServer(baselineBundle, candidateBundle) {
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>P837 WebKit Perf Harness</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, sans-serif; font-size: 14px; }
    #app { padding: 8px; }
    article { margin-bottom: 8px; border-bottom: 1px solid #eee; padding-bottom: 6px; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #ccc; padding: 4px; }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>
    // Offline benchmark harness: prevent background Host feed sockets/polls from logging network errors.
    window.WebSocket = class OfflineHarnessWebSocket {
      constructor() {
        this.readyState = 3;
      }
      addEventListener() {}
      removeEventListener() {}
      send() {}
      close() {}
    };
    window.fetch = () => Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  </script>
  <script src="/baseline.bundle.js"></script>
  <script>delete globalThis.__js_sdk_entrypoint;</script>
  <script src="/candidate.bundle.js"></script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/baseline.bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(baselineBundle);
      return;
    }
    if (reqPath === '/candidate.bundle.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(candidateBundle);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function logLogSlope(xs, ys) {
  const pts = [];
  for (let i = 0; i < xs.length; i += 1) {
    if (xs[i] > 0 && ys[i] > 0) {
      pts.push([Math.log(xs[i]), Math.log(ys[i])]);
    }
  }
  if (pts.length < 2) return 0;
  const meanX = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const meanY = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let num = 0;
  let den = 0;
  for (const [x, y] of pts) {
    num += (x - meanX) * (y - meanY);
    den += (x - meanX) * (x - meanX);
  }
  return den === 0 ? 0 : num / den;
}

function buildAnnotatedMessages(setTag, origin) {
  const messages = [];
  for (let i = 0; i < 80; i += 1) {
    const key = `${setTag}-msg-${i}`;
    const eventId = `$evt_${setTag}_${i}`;
    const sentinel = `SENTINEL_${setTag}_${i}`;
    if (i < 14) {
      // High-density message matching real p799 stress profile:
      // 10..16 long file_preview_link annotations + Markdown table
      const linkCount = 10 + (i % 7); // 10..16
      const deepSegs = Array.from({ length: 18 }, (_, s) => `layer${setTag}${String(s).padStart(2, '0')}`).join('/');
      const lines = [
        `### ${sentinel} — **Artifact Review** #${i}`,
        '',
        '| File | Status | Scope |',
        '| --- | --- | --- |',
        `| **Batch ${setTag}-${i}** | \`verified\` | *WebKit* & ~~legacy~~ |`,
        `| Summary ${i} | OK | ${origin}/app/scheduler |`,
        '',
      ];
      const annotations = [];
      let cursor = lines.join('\n').length;
      const bodyParts = [lines.join('\n')];
      for (let j = 0; j < linkCount; j += 1) {
        const fileName = `evidence_${setTag}_${i}_${j}.md`;
        const fullPath = `/Users/nobody/workspace/p837-fixture/${deepSegs}/module_${j}/${fileName}`;
        const rawLink = `[${fileName}](file://${fullPath})`;
        const prefix = j === 0 ? '' : '\n';
        const line = `${prefix}- Item ${j + 1}: ${rawLink} — **checked**`;
        const startUtf16 = cursor + prefix.length + `- Item ${j + 1}: `.length;
        annotations.push({
          kind: 'file_preview_link',
          source: 'markdown_link',
          display_text: fileName,
          collapsed_display_text: fileName,
          path_display_text: fullPath,
          file_path: fullPath,
          raw_text: rawLink,
          target: `/app/file-preview?path=${encodeURIComponent(fullPath)}&mode=rendered`,
          start_utf16: startUtf16,
          end_utf16: startUtf16 + rawLink.length,
        });
        bodyParts.push(line);
        cursor += line.length;
      }
      messages.push({
        key,
        eventId,
        sentinel,
        body: bodyParts.join(''),
        annotations,
        expectedAnchors: linkCount + 1, // file links + /app/scheduler link in table
        expectedTables: 1,
      });
    } else {
      const body =
        i % 3 === 0
          ? `${sentinel}: **Update** with *italic*, ~~old~~, \`code_${i}\`, and https://example.com/path/${setTag}/${i}`
          : i % 3 === 1
            ? `${sentinel}: 中文**粗體**說明，請見 https://example.com/doc/${setTag}/${i}。後續說明`
            : `${sentinel}: Normal message with snake_case_${i} and \\*literal\\* text.`;
      messages.push({
        key,
        eventId,
        sentinel,
        body,
        annotations: [],
        expectedAnchors: i % 3 === 2 ? 0 : 1,
        expectedTables: 0,
      });
    }
  }
  return messages;
}

function buildShortControlMessages(setTag) {
  const messages = [];
  for (let i = 0; i < 80; i += 1) {
    const sentinel = `SHORT_${setTag}_${i}`;
    messages.push({
      key: `short-${setTag}-${i}`,
      eventId: `$short_${setTag}_${i}`,
      sentinel,
      body: `${sentinel}: Quick status reply number ${i} with **ok** and \`v${i}\`.`,
      annotations: [],
      expectedAnchors: 0,
      expectedTables: 0,
    });
  }
  return messages;
}

async function runSingleLaunch(launchIndex, origin) {
  const browser = await webkit.launch({ headless: true });
  const pageErrors = [];
  const consoleErrors = [];
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => {
      pageErrors.push(String(err));
      console.error('  [pageerror]', String(err));
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
        console.error('  [console.error]', msg.text());
      }
    });

    const targetUrl = `${origin}/app/sessions/perf-session/chat`;
    await page.goto(targetUrl, { waitUntil: 'load' });

    const setA = buildAnnotatedMessages('A', origin);
    const setB = buildAnnotatedMessages('B', origin);
    const shortA = buildShortControlMessages('SA');
    const shortB = buildShortControlMessages('SB');

    const result = await page.evaluate(
      async ({ origin: pageOrigin, setA: annotatedA, setB: annotatedB, shortA: ctrlA, shortB: ctrlB }) => {
        const B = window.__P837_BASELINE__;
        const C = window.__P837_CANDIDATE__;
        if (!B || !C) throw new Error('Harness bundles missing on window');

        const hashString = (str) => {
          let h = 2166136261 >>> 0;
          for (let i = 0; i < str.length; i += 1) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619) >>> 0;
          }
          return h.toString(16).padStart(8, '0');
        };

        const checkMatchEqual = (c, b, label) => {
          if (b === null) {
            if (c !== null) throw new Error(`${label}: expected null, got ${c[0]}`);
            return;
          }
          if (c === null) throw new Error(`${label}: expected ${b[0]}, got null`);
          if (c.length !== b.length) throw new Error(`${label}: length ${c.length} !== ${b.length}`);
          for (let i = 0; i < b.length; i += 1) {
            if (c[i] !== b[i]) throw new Error(`${label}: [${i}] ${String(c[i])} !== ${String(b[i])}`);
          }
          if (c.index !== b.index) throw new Error(`${label}: index ${c.index} !== ${b.index}`);
          if (c.input !== b.input) throw new Error(`${label}: input mismatch`);
        };

        // ---- C-00: In-WebKit semantic parity pre-check ----
        const paritySamples = [
          '',
          'plain text',
          '😀中文 **bold**',
          '***bold-italic***',
          '\\\\**bold**',
          '\\\\*italic*',
          '\\\\\\**x**',
          '**one\\**two**',
          'prefixhttps://example.com/a*b*c',
          'HTTPS://example.com/a*b*c',
          'mailto:user*name*@example.com',
          'file:///tmp/a*b*c',
          '**https://example.com/a**',
          'https://example.com/a**b c**d**',
          'https://example.com/a*b_c~d|e **outside**',
          'a\\*b',
          '中文https://example.com/a*b*c中文',
          '| A | B |\n| --- | --- |\n| **x** | https://example.com/a*b*c |',
        ];
        const rulesList = ['BoldRule', 'ItalicRule1', 'StrikeRule', 'SpoilerRule', 'EscapeRule'];
        for (const s of paritySamples) {
          for (const rn of rulesList) {
            checkMatchEqual(C[rn].match(s), B[rn].match(s), `C-00 ${rn} (${s})`);
          }
          checkMatchEqual(s.match(new RegExp(C.CAP_INLINE_SEQ)), s.match(new RegExp(B.CAP_INLINE_SEQ)), `C-00 CAP raw (${s})`);
          if (C.escapeMarkdownInlineSequences(s) !== B.escapeMarkdownInlineSequences(s)) {
            throw new Error(`C-00 escape mismatch on ${s}`);
          }
          if (C.unescapeMarkdownInlineSequences(s) !== B.unescapeMarkdownInlineSequences(s)) {
            throw new Error(`C-00 unescape mismatch on ${s}`);
          }
          if (C.parseInlineMD(s) !== B.parseInlineMD(s)) {
            throw new Error(`C-00 parseInlineMD mismatch on ${s}`);
          }
          if (C.parseBlockMD(s, C.parseInlineMD) !== B.parseBlockMD(s, B.parseInlineMD)) {
            throw new Error(`C-00 parseBlockMD mismatch on ${s}`);
          }
        }

        // High-precision per-call median timing helper (compensates for WebKit 1ms timer coarsening)
        const measureMsPerCall = (fn, opts = {}) => {
          const minBatchMs = opts.minBatchMs ?? 16;
          const maxIters = opts.maxIters ?? 250000;
          const samples = opts.samples ?? 5;

          // Warmup
          let lastOut = fn();
          lastOut = fn();

          // Calibrate batch iterations so each batch >= minBatchMs
          let iters = 1;
          while (iters < maxIters) {
            const t0 = performance.now();
            for (let i = 0; i < iters; i += 1) lastOut = fn();
            const dt = performance.now() - t0;
            if (dt >= minBatchMs) break;
            iters = Math.min(maxIters, dt < 2 ? iters * 8 : Math.ceil((iters * minBatchMs) / dt));
          }

          const perCall = [];
          for (let s = 0; s < samples; s += 1) {
            const t0 = performance.now();
            for (let i = 0; i < iters; i += 1) lastOut = fn();
            const dt = performance.now() - t0;
            perCall.push(dt / iters);
          }
          perCall.sort((a, b) => a - b);
          const med = perCall[Math.floor(perCall.length / 2)];
          return { medianMs: med, iters, out: lastOut };
        };

        const runOp = (impl, op, text) => {
          switch (op) {
            case 'BoldRule':
              return impl.BoldRule.match(text);
            case 'ItalicRule1':
              return impl.ItalicRule1.match(text);
            case 'StrikeRule':
              return impl.StrikeRule.match(text);
            case 'SpoilerRule':
              return impl.SpoilerRule.match(text);
            case 'EscapeRule':
              return impl.EscapeRule.match(text);
            case 'CAP_INLINE_SEQ': {
              const r = new RegExp(`(${impl.CAP_INLINE_SEQ})`, 'g');
              const hits = [];
              let m;
              while ((m = r.exec(text)) !== null) hits.push(m[1]);
              return hits.join(',');
            }
            case 'escapeMarkdownInlineSequences':
              return impl.escapeMarkdownInlineSequences(text);
            case 'parseInlineMD':
              return impl.parseInlineMD(text);
            case 'parseBlockMD':
              return impl.parseBlockMD(text, impl.parseInlineMD);
            default:
              throw new Error(`Unknown op ${op}`);
          }
        };

        // ---- C-01: Sparse long URL scaling ----
        const sparseLengths = [250, 500, 1000, 2000, 4000];
        const c01Ops = [
          'BoldRule',
          'ItalicRule1',
          'StrikeRule',
          'SpoilerRule',
          'EscapeRule',
          'CAP_INLINE_SEQ',
          'escapeMarkdownInlineSequences',
          'parseInlineMD',
          'parseBlockMD',
        ];
        const c01 = {};
        for (const op of c01Ops) {
          c01[op] = {};
          for (const n of sparseLengths) {
            const prefix = 'https://example.com/resource/';
            const url = prefix + 'a'.repeat(Math.max(1, n - prefix.length));
            const baseRes = measureMsPerCall(() => runOp(B, op, url), { minBatchMs: 8, maxIters: 4000, samples: 5 });
            const candRes = measureMsPerCall(() => runOp(C, op, url), { minBatchMs: 18, maxIters: 250000, samples: 5 });
            const baseStr = baseRes.out === null ? 'null' : String(baseRes.out);
            const candStr = candRes.out === null ? 'null' : String(candRes.out);
            if (baseStr !== candStr) {
              throw new Error(`C-01 parity failure for ${op} N=${n}`);
            }
            c01[op][n] = {
              baselineMs: baseRes.medianMs,
              candidateMs: candRes.medianMs,
              speedup: baseRes.medianMs / Math.max(candRes.medianMs, 1e-6),
              checksum: hashString(candStr),
            };
          }
        }

        // ---- C-02: Real long file-preview bridge URL scaling ----
        const makeBridgeInput = (targetLen, useAmpEntity) => {
          const amp = useAmpEntity ? '&amp;' : '&';
          const head = `[report.md](${pageOrigin}/app/sessions/perf-session/file-preview?path=%2FUsers%2Fdev%2F`;
          const tail = `%2Freport.md${amp}return_path=%2Fapp%2Fsessions%2Fperf-session%2Fchat%3Ffocus_event_id%3D%24evt1${amp}__oa_link=0${amp}__oa_bridge=bridge-id-0001)`;
          const padNeeded = Math.max(12, targetLen - head.length - tail.length);
          let segs = '';
          let idx = 0;
          while (segs.length < padNeeded) {
            segs += `seg${String(idx).padStart(3, '0')}%2F`;
            idx += 1;
          }
          return `${head}${segs.slice(0, padNeeded)}${tail}`;
        };

        const c02 = { parseInlineMD: {}, parseBlockMD: {}, ampEntityCheck: {} };
        for (const n of sparseLengths) {
          const bridgeRaw = makeBridgeInput(n, false);
          const bridgeAmp = makeBridgeInput(n, true);
          for (const op of ['parseInlineMD', 'parseBlockMD']) {
            const baseRes = measureMsPerCall(() => runOp(B, op, bridgeRaw), { minBatchMs: 8, maxIters: 2000, samples: 5 });
            const candRes = measureMsPerCall(() => runOp(C, op, bridgeRaw), { minBatchMs: 18, maxIters: 250000, samples: 5 });
            if (baseRes.out !== candRes.out) {
              throw new Error(`C-02 parity failure for ${op} N=${n}`);
            }
            if (!String(candRes.out).includes('<a data-md href="') || !String(candRes.out).includes('report.md</a>')) {
              throw new Error(`C-02 anchor corrupted for ${op} N=${n}`);
            }
            c02[op][n] = {
              baselineMs: baseRes.medianMs,
              candidateMs: candRes.medianMs,
              speedup: baseRes.medianMs / Math.max(candRes.medianMs, 1e-6),
              checksum: hashString(String(candRes.out)),
            };
          }
          // Verify &amp; entity bridge form parity + timing at each N
          const baseAmp = measureMsPerCall(() => runOp(B, 'parseInlineMD', bridgeAmp), { minBatchMs: 8, maxIters: 2000, samples: 5 });
          const candAmp = measureMsPerCall(() => runOp(C, 'parseInlineMD', bridgeAmp), { minBatchMs: 18, maxIters: 250000, samples: 5 });
          if (baseAmp.out !== candAmp.out) {
            throw new Error(`C-02 &amp; parity failure N=${n}`);
          }
          c02.ampEntityCheck[n] = {
            baselineMs: baseAmp.medianMs,
            candidateMs: candAmp.medianMs,
            speedup: baseAmp.medianMs / Math.max(candAmp.medianMs, 1e-6),
            checksum: hashString(String(candAmp.out)),
          };
        }

        // ---- C-03: Trailing valid symbols inside vs outside long URL ----
        const longBaseUrl = 'https://example.com/resource/' + 'x'.repeat(1970);
        const c03Cases = [
          { name: 'inside_bold', text: `${longBaseUrl}**hidden**`, expectBold: false },
          { name: 'inside_italic', text: `${longBaseUrl}*hidden*`, expectBold: false },
          { name: 'inside_strike', text: `${longBaseUrl}~~hidden~~`, expectBold: false },
          { name: 'inside_spoiler', text: `${longBaseUrl}||hidden||`, expectBold: false },
          { name: 'inside_escape', text: `${longBaseUrl}\\*`, expectBold: false },
          { name: 'outside_bold', text: `${longBaseUrl} **visible**`, expectBold: true },
        ];
        const c03 = [];
        for (const tc of c03Cases) {
          const baseOut = B.parseInlineMD(tc.text);
          const candOut = C.parseInlineMD(tc.text);
          if (baseOut !== candOut) {
            throw new Error(`C-03 parity mismatch on ${tc.name}`);
          }
          if (tc.expectBold) {
            if (!candOut.includes('<strong data-md="**">visible</strong>')) {
              throw new Error(`C-03 missing outside bold on ${tc.name}`);
            }
          } else if (/<(strong|i|s|span)\b/.test(candOut)) {
            throw new Error(`C-03 unexpected formatting inside URL on ${tc.name}`);
          }
          const candTime = measureMsPerCall(() => C.parseInlineMD(tc.text), { minBatchMs: 10, maxIters: 2000, samples: 5 });
          c03.push({ name: tc.name, parityOk: true, candidateMs: candTime.medianMs, checksum: hashString(candOut) });
        }

        // ---- C-04: Dense-symbol adversarial URLs (B-05 scaling) ----
        const denseTokens = ['*a', '**a', '~~a', '||a', '\\*', '_'];
        const denseKs = [32, 64, 128, 256, 512];
        const c04Rules = ['BoldRule', 'ItalicRule1', 'StrikeRule', 'SpoilerRule', 'EscapeRule', 'escapeMarkdownInlineSequences', 'parseInlineMD', 'CAP_INLINE_SEQ'];
        const c04 = {};
        for (const op of c04Rules) {
          c04[op] = {};
          for (const tok of denseTokens) {
            c04[op][tok] = {};
            for (const k of denseKs) {
              const url = `https://example.com/${tok.repeat(k)}`;
              const baseRes = measureMsPerCall(() => runOp(B, op, url), { minBatchMs: 6, maxIters: 2000, samples: 3 });
              const candRes = measureMsPerCall(() => runOp(C, op, url), { minBatchMs: 16, maxIters: 250000, samples: 5 });
              const baseStr = baseRes.out === null ? 'null' : String(baseRes.out);
              const candStr = candRes.out === null ? 'null' : String(candRes.out);
              if (baseStr !== candStr) {
                throw new Error(`C-04 parity failure op=${op} tok=${tok} k=${k}`);
              }
              c04[op][tok][k] = {
                baselineMs: baseRes.medianMs,
                candidateMs: candRes.medianMs,
                speedup: baseRes.medianMs / Math.max(candRes.medianMs, 1e-6),
              };
            }
          }
        }

        // ---- C-05: 80-message RenderBody hot-swap stress test (Annotated + Short Control) ----
        const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

        const runSwapBenchmark = async (impl, datasetA, datasetB, swapsEachDirection) => {
          const container = document.getElementById('app');
          container.innerHTML = '';

          const verifyDom = (dataset, phaseLabel) => {
            const articles = container.querySelectorAll('article');
            if (articles.length !== dataset.length) {
              throw new Error(`C-05 ${phaseLabel}: expected ${dataset.length} articles, got ${articles.length}`);
            }
            const html = container.innerHTML;
            if (html.includes('__oa_link') || html.includes('__oa_bridge')) {
              throw new Error(`C-05 ${phaseLabel}: leaked bridge param in DOM`);
            }
            let totalAnchors = 0;
            let totalTables = 0;
            for (let i = 0; i < dataset.length; i += 1) {
              const msg = dataset[i];
              const art = articles[i];
              if (!art.textContent.includes(msg.sentinel)) {
                throw new Error(`C-05 ${phaseLabel}: missing sentinel ${msg.sentinel}`);
              }
              const anchors = art.querySelectorAll('a');
              if (anchors.length !== msg.expectedAnchors) {
                throw new Error(`C-05 ${phaseLabel}: msg ${i} expected ${msg.expectedAnchors} anchors, got ${anchors.length}`);
              }
              totalAnchors += anchors.length;
              const tables = art.querySelectorAll('table');
              if (tables.length !== msg.expectedTables) {
                throw new Error(`C-05 ${phaseLabel}: msg ${i} expected ${msg.expectedTables} tables, got ${tables.length}`);
              }
              totalTables += tables.length;
            }
            const strongCount = container.querySelectorAll('strong').length;
            if (strongCount === 0) {
              throw new Error(`C-05 ${phaseLabel}: zero <strong> elements (possible plain-text fallback V-09)`);
            }
            return { totalAnchors, totalTables, strongCount, textChecksum: hashString(container.textContent || '') };
          };

          // Initial mount
          const mountStart = performance.now();
          const handle = impl.mountMessageList(container, datasetA);
          const mountCommitMs = performance.now() - mountStart;
          await nextFrame();
          const mountPaintMs = performance.now() - mountStart;
          const sigA = verifyDom(datasetA, 'initial-A');

          const aToBCommit = [];
          const aToBPaint = [];
          const bToACommit = [];
          const bToAPaint = [];
          let sigB = null;

          for (let iter = 0; iter < swapsEachDirection; iter += 1) {
            // Fresh keys per swap iteration to guarantee React.memo NEVER short-circuits (V-08)
            const iterB = datasetB.map((m) => ({ ...m, key: `${m.key}-it${iter}` }));
            const tB0 = performance.now();
            handle.swap(iterB);
            const tBCommit = performance.now() - tB0;
            await nextFrame();
            const tBPaint = performance.now() - tB0;
            aToBCommit.push(tBCommit);
            aToBPaint.push(tBPaint);
            if (iter === 0 || iter === swapsEachDirection - 1) {
              sigB = verifyDom(iterB, `swap-AtoB-${iter}`);
            }

            const iterA = datasetA.map((m) => ({ ...m, key: `${m.key}-it${iter}` }));
            const tA0 = performance.now();
            handle.swap(iterA);
            const tACommit = performance.now() - tA0;
            await nextFrame();
            const tAPaint = performance.now() - tA0;
            bToACommit.push(tACommit);
            bToAPaint.push(tAPaint);
            if (iter === swapsEachDirection - 1) {
              verifyDom(iterA, `swap-BtoA-${iter}`);
            }
          }

          handle.unmount();
          container.innerHTML = '';

          return {
            mountCommitMs,
            mountPaintMs,
            aToBCommit,
            aToBPaint,
            bToACommit,
            bToAPaint,
            sigA,
            sigB,
          };
        };

        const SWAPS = 20;
        const annotatedBaseline = await runSwapBenchmark(B, annotatedA, annotatedB, SWAPS);
        const annotatedCandidate = await runSwapBenchmark(C, annotatedA, annotatedB, SWAPS);

        if (
          annotatedBaseline.sigA.textChecksum !== annotatedCandidate.sigA.textChecksum ||
          annotatedBaseline.sigB.textChecksum !== annotatedCandidate.sigB.textChecksum ||
          annotatedBaseline.sigA.totalAnchors !== annotatedCandidate.sigA.totalAnchors ||
          annotatedBaseline.sigB.totalAnchors !== annotatedCandidate.sigB.totalAnchors ||
          annotatedBaseline.sigA.totalTables !== annotatedCandidate.sigA.totalTables
        ) {
          throw new Error('C-05 annotated DOM parity mismatch between baseline and candidate');
        }

        const shortBaseline = await runSwapBenchmark(B, ctrlA, ctrlB, SWAPS);
        const shortCandidate = await runSwapBenchmark(C, ctrlA, ctrlB, SWAPS);

        if (
          shortBaseline.sigA.textChecksum !== shortCandidate.sigA.textChecksum ||
          shortBaseline.sigB.textChecksum !== shortCandidate.sigB.textChecksum
        ) {
          throw new Error('C-05 short control DOM parity mismatch between baseline and candidate');
        }

        return {
          userAgent: navigator.userAgent,
          viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
          c00ParityCases: paritySamples.length,
          c01,
          c02,
          c03,
          c04,
          c05: {
            swapsPerDirection: SWAPS,
            annotated: { baseline: annotatedBaseline, candidate: annotatedCandidate },
            shortControl: { baseline: shortBaseline, candidate: shortCandidate },
          },
        };
      },
      { origin, setA, setB, shortA, shortB }
    );

    // Compute aggregate scaling stats & evaluate C-00 + C-06 for this launch
    const sparseNs = [500, 1000, 2000, 4000];
    const summarizeSeries = (mapByN, field) => {
      const ys = sparseNs.map((n) => mapByN[n][field]);
      const ratio2000_1000 = mapByN[2000][field] / Math.max(mapByN[1000][field], 1e-6);
      const ratio4000_2000 = mapByN[4000][field] / Math.max(mapByN[2000][field], 1e-6);
      const ratio4000_500 = mapByN[4000][field] / Math.max(mapByN[500][field], 1e-6);
      const slope = logLogSlope(sparseNs, ys);
      return { ratio2000_1000, ratio4000_2000, ratio4000_500, slope };
    };

    const c01Stats = {};
    for (const [op, data] of Object.entries(result.c01)) {
      c01Stats[op] = {
        baseline: summarizeSeries(data, 'baselineMs'),
        candidate: summarizeSeries(data, 'candidateMs'),
      };
    }

    const c02Stats = {
      parseInlineMD: {
        baseline: summarizeSeries(result.c02.parseInlineMD, 'baselineMs'),
        candidate: summarizeSeries(result.c02.parseInlineMD, 'candidateMs'),
        speedup2000: result.c02.parseInlineMD[2000].speedup,
        speedup4000: result.c02.parseInlineMD[4000].speedup,
      },
      parseBlockMD: {
        baseline: summarizeSeries(result.c02.parseBlockMD, 'baselineMs'),
        candidate: summarizeSeries(result.c02.parseBlockMD, 'candidateMs'),
        speedup2000: result.c02.parseBlockMD[2000].speedup,
        speedup4000: result.c02.parseBlockMD[4000].speedup,
      },
    };

    // C-00 baseline superlinear qualification
    const baseParseSlope = c01Stats.parseInlineMD.baseline.slope;
    const baseParseRatio = c01Stats.parseInlineMD.baseline.ratio4000_2000;
    const baselineQualified = baseParseSlope >= 1.55 || baseParseRatio >= 2.8;

    // C-04 dense-symbol summary
    const denseKs = [64, 128, 256, 512];
    const c04Stats = {};
    for (const [op, byTok] of Object.entries(result.c04)) {
      c04Stats[op] = {};
      for (const [tok, byK] of Object.entries(byTok)) {
        const baseYs = denseKs.map((k) => byK[k].baselineMs);
        const candYs = denseKs.map((k) => byK[k].candidateMs);
        c04Stats[op][tok] = {
          baselineSlope: logLogSlope(denseKs, baseYs),
          candidateSlope: logLogSlope(denseKs, candYs),
          candidateRatio512_256: byK[512].candidateMs / Math.max(byK[256].candidateMs, 1e-6),
          baseline512Ms: byK[512].baselineMs,
          candidate512Ms: byK[512].candidateMs,
          speedup512: byK[512].speedup,
        };
      }
    }

    // C-05 swap stats
    const summarizeSwaps = (rec) => {
      const allCommit = [...rec.aToBCommit, ...rec.bToACommit];
      const allPaint = [...rec.aToBPaint, ...rec.bToAPaint];
      return {
        mountCommitMs: rec.mountCommitMs,
        mountPaintMs: rec.mountPaintMs,
        commitMedianMs: median(allCommit),
        commitP90Ms: percentile(allCommit, 90),
        paintMedianMs: median(allPaint),
        paintP90Ms: percentile(allPaint, 90),
      };
    };

    const annBaseSummary = summarizeSwaps(result.c05.annotated.baseline);
    const annCandSummary = summarizeSwaps(result.c05.annotated.candidate);
    const shortBaseSummary = summarizeSwaps(result.c05.shortControl.baseline);
    const shortCandSummary = summarizeSwaps(result.c05.shortControl.candidate);

    const annCommitMedReductionPct =
      ((annBaseSummary.commitMedianMs - annCandSummary.commitMedianMs) / annBaseSummary.commitMedianMs) * 100;
    const annCommitP90ReductionPct =
      ((annBaseSummary.commitP90Ms - annCandSummary.commitP90Ms) / annBaseSummary.commitP90Ms) * 100;
    const annPaintMedReductionPct =
      ((annBaseSummary.paintMedianMs - annCandSummary.paintMedianMs) / annBaseSummary.paintMedianMs) * 100;
    const annPaintP90ReductionPct =
      ((annBaseSummary.paintP90Ms - annCandSummary.paintP90Ms) / annBaseSummary.paintP90Ms) * 100;

    const shortPaintDeltaMs = shortCandSummary.paintMedianMs - shortBaseSummary.paintMedianMs;
    const shortPaintDeltaPct = (shortPaintDeltaMs / Math.max(shortBaseSummary.paintMedianMs, 1e-6)) * 100;
    const shortRegressed = shortPaintDeltaPct > 15 && shortPaintDeltaMs > 2;

    // Evaluate C-06 checks for this launch
    const checks = [];
    const addCheck = (name, ok, detail) => checks.push({ name, ok, detail });

    addCheck(
      'C-00 baseline superlinear qualification',
      baselineQualified,
      `baseline parseInlineMD slope=${baseParseSlope.toFixed(2)}, T(4000)/T(2000)=${baseParseRatio.toFixed(2)}`
    );
    addCheck(
      'C-06 zero WebKit uncaught errors',
      pageErrors.length === 0 && consoleErrors.length === 0,
      `pageErrors=${pageErrors.length}, consoleErrors=${consoleErrors.length}`
    );

    // Sparse URL (C-01) scaling across all 9 ops
    for (const op of Object.keys(c01Stats)) {
      const s = c01Stats[op].candidate;
      const ok = s.ratio2000_1000 <= 2.5 && s.ratio4000_2000 <= 2.5 && s.ratio4000_500 <= 12 && s.slope <= 1.35;
      addCheck(
        `C-01 sparse scaling (${op})`,
        ok,
        `r2k/1k=${s.ratio2000_1000.toFixed(2)}, r4k/2k=${s.ratio4000_2000.toFixed(2)}, r4k/500=${s.ratio4000_500.toFixed(2)}, slope=${s.slope.toFixed(2)}`
      );
    }

    // Long bridge URL (C-02) scaling & >=3x speedup
    for (const op of ['parseInlineMD', 'parseBlockMD']) {
      const st = c02Stats[op];
      const s = st.candidate;
      const scalingOk = s.ratio2000_1000 <= 2.5 && s.ratio4000_2000 <= 2.5 && s.ratio4000_500 <= 12 && s.slope <= 1.35;
      addCheck(
        `C-02 bridge scaling (${op})`,
        scalingOk,
        `r2k/1k=${s.ratio2000_1000.toFixed(2)}, r4k/2k=${s.ratio4000_2000.toFixed(2)}, r4k/500=${s.ratio4000_500.toFixed(2)}, slope=${s.slope.toFixed(2)}`
      );
      addCheck(
        `C-02 bridge >=3x speedup (${op})`,
        st.speedup2000 >= 3 && st.speedup4000 >= 3,
        `2000=${st.speedup2000.toFixed(1)}x, 4000=${st.speedup4000.toFixed(1)}x`
      );
    }

    // C-04 dense-symbol: 5 inline rules + escapeMarkdownInlineSequences must NOT show quadratic growth
    for (const op of ['BoldRule', 'ItalicRule1', 'StrikeRule', 'SpoilerRule', 'EscapeRule', 'escapeMarkdownInlineSequences']) {
      let maxSlope = 0;
      let maxRatio = 0;
      let worstTok = '';
      for (const [tok, st] of Object.entries(c04Stats[op])) {
        if (st.candidateSlope > maxSlope) {
          maxSlope = st.candidateSlope;
          worstTok = tok;
        }
        if (st.candidateRatio512_256 > maxRatio) {
          maxRatio = st.candidateRatio512_256;
        }
      }
      addCheck(
        `C-04 dense non-quadratic (${op})`,
        maxSlope <= 1.35 && maxRatio <= 2.5,
        `maxSlope=${maxSlope.toFixed(2)} (${worstTok}), maxRatio512/256=${maxRatio.toFixed(2)}`
      );
    }

    // C-04 CAP_INLINE_SEQ must not worsen relative to baseline (allow 15% + 0.5ms jitter tolerance)
    let capWorsened = false;
    let capWorstRatio = 0;
    for (const [tok, st] of Object.entries(c04Stats.CAP_INLINE_SEQ)) {
      const ratio = st.candidate512Ms / Math.max(st.baseline512Ms, 1e-6);
      if (ratio > capWorstRatio) capWorstRatio = ratio;
      if (ratio > 1.2 && st.candidate512Ms - st.baseline512Ms > 0.5) capWorsened = true;
    }
    addCheck(
      'C-04 CAP_INLINE_SEQ non-worsening',
      !capWorsened,
      `worst candidate/baseline at k=512 = ${capWorstRatio.toFixed(2)}x`
    );

    // C-05 80-message annotated hot-swap >=40% median and >=30% p90 reduction
    addCheck(
      'C-05 annotated hot-swap commit reduction (>=40% med, >=30% p90)',
      annCommitMedReductionPct >= 40 && annCommitP90ReductionPct >= 30,
      `med ${annBaseSummary.commitMedianMs.toFixed(1)}ms -> ${annCandSummary.commitMedianMs.toFixed(1)}ms (-${annCommitMedReductionPct.toFixed(1)}%), p90 ${annBaseSummary.commitP90Ms.toFixed(1)}ms -> ${annCandSummary.commitP90Ms.toFixed(1)}ms (-${annCommitP90ReductionPct.toFixed(1)}%)`
    );
    addCheck(
      'C-05 annotated hot-swap paint reduction (>=40% med, >=30% p90)',
      annPaintMedReductionPct >= 40 && annPaintP90ReductionPct >= 30,
      `med ${annBaseSummary.paintMedianMs.toFixed(1)}ms -> ${annCandSummary.paintMedianMs.toFixed(1)}ms (-${annPaintMedReductionPct.toFixed(1)}%), p90 ${annBaseSummary.paintP90Ms.toFixed(1)}ms -> ${annCandSummary.paintP90Ms.toFixed(1)}ms (-${annPaintP90ReductionPct.toFixed(1)}%)`
    );
    addCheck(
      'C-05 short-message control non-regression',
      !shortRegressed,
      `paint med ${shortBaseSummary.paintMedianMs.toFixed(2)}ms -> ${shortCandSummary.paintMedianMs.toFixed(2)}ms (delta ${shortPaintDeltaMs >= 0 ? '+' : ''}${shortPaintDeltaMs.toFixed(2)}ms / ${shortPaintDeltaPct >= 0 ? '+' : ''}${shortPaintDeltaPct.toFixed(1)}%)`
    );

    const allPassed = checks.every((c) => c.ok);
    const failedChecks = checks.filter((c) => !c.ok);

    return {
      launch: launchIndex + 1,
      webkitVersion: browser.version(),
      userAgent: result.userAgent,
      viewport: result.viewport,
      baselineQualified,
      pageErrors,
      consoleErrors,
      c00ParityCases: result.c00ParityCases,
      c01: result.c01,
      c01Stats,
      c02: result.c02,
      c02Stats,
      c03: result.c03,
      c04Stats,
      c05: {
        swapsPerDirection: result.c05.swapsPerDirection,
        annotated: {
          baseline: annBaseSummary,
          candidate: annCandSummary,
          commitMedianReductionPct: annCommitMedReductionPct,
          commitP90ReductionPct: annCommitP90ReductionPct,
          paintMedianReductionPct: annPaintMedReductionPct,
          paintP90ReductionPct: annPaintP90ReductionPct,
          domParity: {
            setA: result.c05.annotated.candidate.sigA,
            setB: result.c05.annotated.candidate.sigB,
          },
        },
        shortControl: {
          baseline: shortBaseSummary,
          candidate: shortCandSummary,
          paintDeltaMs: shortPaintDeltaMs,
          paintDeltaPct: shortPaintDeltaPct,
        },
      },
      checks,
      allPassed,
      failedChecks,
    };
  } finally {
    await browser.close();
  }
}

const workDir = mkdtempSync(path.join(os.tmpdir(), 'oysterun-p837-webkit-'));
let server = null;
try {
  const { baselineBundle, candidateBundle, baselineSha256, candidateSha256 } =
    await compileBrowserBundles(workDir);
  const started = await startHarnessServer(baselineBundle, candidateBundle);
  server = started.server;

  const launchReports = [];
  for (let i = 0; i < launches; i += 1) {
    console.log(`\n=== P837 WebKit Launch ${i + 1}/${launches} ===`);
    const report = await runSingleLaunch(i, started.origin);
    launchReports.push(report);
    for (const c of report.checks) {
      console.log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}`);
    }
  }

  const qualifiedCount = launchReports.filter((r) => r.baselineQualified).length;
  const passedCount = launchReports.filter((r) => r.allPassed).length;
  const requiredPasses = launches >= 3 ? 2 : launches;

  // Check if any check failed across >=2 launches (reproducible failure)
  const failCountByCheck = new Map();
  for (const r of launchReports) {
    for (const fc of r.failedChecks) {
      failCountByCheck.set(fc.name, (failCountByCheck.get(fc.name) || 0) + 1);
    }
  }
  const reproducibleFailures = [...failCountByCheck.entries()]
    .filter(([, count]) => count >= (launches >= 3 ? 2 : 1))
    .map(([name, count]) => `${name} (${count}/${launches})`);

  const status =
    qualifiedCount < requiredPasses
      ? 'inconclusive'
      : passedCount >= requiredPasses && reproducibleFailures.length === 0
        ? 'PASS'
        : 'FAIL';

  const summary = {
    phase: 'P837',
    timestamp: new Date().toISOString(),
    environment: {
      playwrightSpec: pkgJson.devDependencies['@playwright/test'],
      webkitVersion: launchReports[0]?.webkitVersion ?? 'unknown',
      userAgent: launchReports[0]?.userAgent ?? 'unknown',
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      nodeVersion: process.version,
      baselineFingerprint: baselineSha256,
      candidateFingerprint: candidateSha256,
    },
    launchesRequested: launches,
    launchesQualified: qualifiedCount,
    launchesAllPassed: passedCount,
    requiredPasses,
    reproducibleFailures,
    status,
    launches: launchReports,
  };

  if (jsonOutPath) {
    writeFileSync(jsonOutPath, JSON.stringify(summary, null, 2));
    console.log(`\nWrote JSON report to ${jsonOutPath}`);
  }

  console.log(`\n=== P837 WebKit Summary ===`);
  console.log(`Status: ${status} (${passedCount}/${launches} launches passed all C-06 checks; qualified=${qualifiedCount}/${launches})`);
  console.log(`WebKit: ${summary.environment.webkitVersion} | UA: ${summary.environment.userAgent}`);

  assert.strictEqual(
    status,
    'PASS',
    `P837 WebKit verification ${status}: reproducibleFailures=${JSON.stringify(reproducibleFailures)}`
  );
} finally {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(workDir, { recursive: true, force: true });
}
