import React from 'react';
import hljs from 'highlight.js/lib/common';
import parse from 'html-react-parser';
import { standalonePreviewParser } from './standalonePreviewParser';

// The original 11.11.1 CDN common build registers these languages alphabetically.
// Registration order is the final tie-breaker in automatic language detection.
// Use a separate instance so no other renderer's configuration is changed.
export const standaloneCodeHighlighter = hljs.newInstance();
for (const name of hljs.listLanguages().sort()) {
  standaloneCodeHighlighter.registerLanguage(name, hljs.getLanguage(name)!.rawDefinition!);
}

/** Match the original 11.11.1 highlightElement detection on escaped text,
 * then let React own the tokens and search marks throughout subsequent updates. */
export function renderStandaloneCode(input: {
  content: string;
  language?: string;
  query: string;
  caseSensitive: boolean;
  currentMatch: number;
}): React.ReactNode {
  const code = document.createElement('code');
  if (input.language) code.className = `language-${input.language}`;
  code.textContent = input.content;
  try {
    standaloneCodeHighlighter.highlightElement(code);
  } catch {
    /* Original consumer retains escaped text. */
  }
  const regex = input.query
    ? new RegExp(
        input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        input.caseSensitive ? 'g' : 'gi'
      )
    : undefined;
  return parse(code.outerHTML, standalonePreviewParser(regex, input.currentMatch));
}
