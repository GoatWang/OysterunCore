import assert from 'node:assert/strict';
import test from 'node:test';
import {renderStandaloneMarkdown} from './standalonePreviewMarkdown.mjs';
test('standalone original document retains paragraphs, line breaks and isolated relative links',()=>{
 const html=renderStandaloneMarkdown('# Heading\n\nAlpha\nBeta\n\n[Sibling](page.html)\n\n[Folder](nested/)');
 assert.match(html,/<h1>Heading<\/h1>/);assert.match(html,/<p>Alpha<br>\nBeta<\/p>/);
 assert.match(html,/<p><a href="page.html" target="_blank" rel="noopener noreferrer">Sibling<\/a><\/p>/);
 assert.match(html,/<p><a href="nested\/" target="_blank" rel="noopener noreferrer">Folder<\/a><\/p>/);
});
test('standalone document escapes raw HTML and retains shared sanitizer boundary for assets',()=>{
 const html=renderStandaloneMarkdown('<script>alert(1)</script>\n\n![fixture](image.png)','http://127.0.0.1:5275/dev/fs-auth/task/notes.md');
 assert.ok(!html.includes('<script>'));assert.match(html,/&lt;script&gt;/);assert.match(html,/src="http:\/\/127.0.0.1:5275\/dev\/fs-auth\/task\/image.png"/);
 assert.ok(!renderStandaloneMarkdown('[bad](javascript:alert(1))').includes('href="javascript:'));
});
