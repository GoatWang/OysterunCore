import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {REFRESH_ICON_PATH} from '../icons/refresh-icon.mjs';

// P405 (Owner design C): every refresh icon draws the one shared Material "refresh" path, filled.
const read=(rel)=>readFileSync(new URL(rel,import.meta.url),'utf8');
const OLD='M20 7v5h-5M20 12a8 8 0 1 0-2 5M20 7l-3-2';
const MATERIAL='M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z';
// P421: the Sessions page and its Refresh Page button are gone; the sidebar keeps its refresh.
const SITES=[
 ['../web-chat/src/oysterun/OysterunSessionSwitcher.tsx',"'../../../icons/refresh-icon.mjs'",2],
 ['../web-chat/src/oysterun/OysterunNotice.tsx',"'../../../icons/refresh-icon.mjs'",1],
 ['../web-chat/src/app/features/room/RoomInput.tsx',"'../../../../../icons/refresh-icon.mjs'",2],
 ['../web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx',"'../../../../../icons/refresh-icon.mjs'",1],
];

test('P405 the shared definition is the Material Icons refresh path with its Apache-2.0 license', () => {
 assert.equal(REFRESH_ICON_PATH, MATERIAL);
 const license=read('../icons/LICENSE-material-icons');
 assert.match(license,/Apache License\s+Version 2\.0, January 2004/);
 assert.match(license,/END OF TERMS AND CONDITIONS/);
 assert.match(read('../icons/README.md'),/google\/material-design-icons/);
});

test('P405 the web chat refresh icons all draw the shared path, filled', () => {
 for(const [rel,importPath,count] of SITES){
  const source=read(rel);
  assert.ok(source.includes(`import { REFRESH_ICON_PATH } from ${importPath};`),rel);
  assert.equal(source.split('<path fill="currentColor" stroke="none" d={REFRESH_ICON_PATH} />').length-1,count,rel);
  assert.ok(!source.includes(OLD),`${rel} still has the old refresh path`);
 }
});

test('P405 the React Scheduler refresh action uses the shared path rather than a glyph', () => {
 const scheduler=read('../web-chat/src/oysterun/surfaces/scheduler/SchedulerSurface.tsx');
 const start=scheduler.indexOf('id="topbar-scheduler-refresh-btn"');
 const button=scheduler.slice(start,scheduler.indexOf('</button>',start));
 assert.match(button,/<path fill="currentColor" stroke="none" d=\{REFRESH_ICON_PATH\} \/>/);
 assert.doesNotMatch(button,/↻/);
 assert.match(button,/aria-label="Refresh schedules"/);
});

test('P405 the rendered notice Retry draws the shared path filled, inside the 14 px icon box', () => {
 const require=createRequire(new URL('../web-chat/package.json',import.meta.url));
 const React=require('react');const TestRenderer=require('react-test-renderer');const ts=require('typescript');
 const output=ts.transpileModule(read('../web-chat/src/oysterun/OysterunNotice.tsx'),{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,esModuleInterop:true,target:ts.ScriptTarget.ES2020}}).outputText;
 const module={exports:{}};
 vm.runInNewContext(output,{module,exports:module.exports,require(id){if(id==='react')return React;if(id.endsWith('.css'))return {};if(id==='../../../icons/refresh-icon.mjs')return {REFRESH_ICON_PATH};throw new Error(`Unexpected dependency ${id}`);}});
 const Notice=Object.values(module.exports).find((value)=>typeof value==='function');
 let tree;TestRenderer.act(()=>{tree=TestRenderer.create(React.createElement(Notice,{message:'Could not open Session.',onRetry:()=>{},onDismiss:()=>{},dismissLabel:'Dismiss'}));});
 const retry=tree.root.findByProps({'aria-label':'Retry'});
 const path=retry.findByType('path');
 assert.deepEqual({d:path.props.d,fill:path.props.fill,stroke:path.props.stroke},{d:MATERIAL,fill:'currentColor',stroke:'none'});
 assert.equal(retry.findByType('svg').props.viewBox,'0 0 24 24');
 const noticeCss=read('../session-data/session-notice.css');
 assert.match(noticeCss,/\.oysterun-notice-controls svg\s*\{[^}]*width:\s*14px;/s);
 assert.match(noticeCss,/\.oysterun-notice-controls svg\s*\{[^}]*height:\s*14px;/s);
});
