import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import TestRenderer from 'react-test-renderer';
import {oysterunSharedModules} from './p732-shared-modules.mjs';
const original=execFileSync('git',['show','d991edc00:dev/client/web/src/index.template.html'],{encoding:'utf8',maxBuffer:20*1024*1024});
const originalPredicate=original.match(/const isSessionSetupFolderPicker =[\s\S]*?const showTopbarAddFolder =[^;]+;/)[0];
const source=readFileSync(new URL('../src/oysterun/surfaces/explorer/StandaloneBrowseSurfaces.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('actual.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='StandaloneTopbar');
const code=ts.transpileModule('export '+node.getText(ast),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;
// P421: Explorer starts with the shared sidebar toggle instead of its ☰ menu.
const OysterunPageSidebarToggle=()=>React.createElement('button',{'aria-label':'Open sidebar'});
// P732: the Folder Picker back arrow is the shared OysterunArrow.
const {OysterunArrow}=oysterunSharedModules(React).controls;
const module={exports:{}};vm.runInNewContext(code,{module,exports:module.exports,React,OysterunPageSidebarToggle,OysterunArrow});
for(const [screen,target] of [['explorer',null],['folder-picker','create-agent-folder'],['folder-picker','host-default-browse-path']]){
 const expected=vm.runInNewContext(originalPredicate+'showTopbarAddFolder',{screen,currentRoute:{targetInputId:target},isExplorer:screen==='explorer'});
 const mounted=TestRenderer.create(React.createElement(module.exports.StandaloneTopbar,{picker:screen==='folder-picker',pickerTarget:target,onCreate(){}}));
 assert.equal(mounted.root.findAllByProps({'aria-label':'Create folder'}).length,expected?1:0);
 mounted.unmount();console.log(`PASS original/actual mounted topbar ${screen}:${target ?? 'none'}=${expected}`);
}
for(const [picker,label] of [[false,'Open sidebar'],[true,'Return to previous page']]){
 const mounted=TestRenderer.create(React.createElement(module.exports.StandaloneTopbar,{picker,onCreate(){}}));
 assert.equal(mounted.root.findAll(n=>n.type==='button'&&n.props['aria-label']===label).length,1);
 mounted.unmount();
}
console.log('PASS P421 Explorer starts with the sidebar toggle; Folder Picker keeps its back arrow');
assert.match(source,/pickerTarget=\{target\}/);console.log('PASS actual picker target is passed to topbar');
