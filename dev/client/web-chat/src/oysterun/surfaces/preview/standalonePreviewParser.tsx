import React from 'react';
import { Text as DOMText, type HTMLReactParserOptions } from 'html-react-parser';
import { findAndReplace } from '../../../app/utils/findAndReplace';

/** Original document search markup; sanitization and link handling remain in RenderBody. */
export function standalonePreviewParser(regex?: RegExp, currentMatch = 0): HTMLReactParserOptions {
  let index = 0;
  return {
    replace(node) {
      if (!regex || !(node instanceof DOMText)) return undefined;
      regex.lastIndex = 0;
      const parts = findAndReplace(node.data, regex, (match, key) => {
        const matchIndex = index++;
        return <mark key={key} className={`pf-match${matchIndex === currentMatch ? ' pf-current' : ''}`}
          data-oysterun-preview-search-match="true"
          data-oysterun-preview-search-current={String(matchIndex === currentMatch)}>{match[0]}</mark>;
      }, text => text);
      return <>{parts}</>;
    },
  };
}
