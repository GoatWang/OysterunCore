import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import * as router from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import ts from 'typescript';
const source = readFileSync(process.env.P286_SEARCH_SOURCE || new URL('../src/app/features/message-search/MessageSearch.tsx', import.meta.url), 'utf8');
const ast = ts.createSourceFile('search.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const declarations = ast.statements.filter(n => (ts.isFunctionDeclaration(n) && n.name?.text === 'MessageSearch') || (ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.name.getText(ast) === 'useSearchPathSearchParams')));
const element = { scrollTop: 0, scrollLeft: 0, scrollTo() {}, addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ width: 390, height: 790 }) };
const input = { value: '' };
const box = React.forwardRef(({ children, ...props }, ref) => React.createElement('div', { ref }, children));
const noop = () => null;
const scope = { React, useCallback:React.useCallback, useEffect:React.useEffect, useMemo:React.useMemo, useRef:React.useRef, useLocation:router.useLocation, useNavigate:router.useNavigate, useSearchParams:router.useSearchParams, useVirtualizer,
  URLSearchParams, SearchOrderBy:{Recent:'recent'}, useMatrixClient:() => ({getRoom:()=>({roomId:'!a'})}), useAtomValue:()=>new Set(), useRooms:()=>['!a'], mDirectAtom:{}, allRoomsAtom:{}, settingsAtom:{}, useSetting:()=>[false],
  getOysterunHostSessionChatFocusPath:()=>undefined, requestOysterunActiveRoomTimelineFocus:()=>false, useRoomNavigate:()=>({navigateRoom(){}}), decodeSearchParamValueArray:()=>['!a'], encodeSearchParamValueArray:()=>'', useMessageSearch:()=>()=>{},
  // Cached data deliberately produces no fetching transition to hide the ref race.
  useInfiniteQuery:()=>({status:'success',data:{pages:[{groups:[{roomId:'!a',items:[]}],highlights:['needle']}]}, fetchNextPage(){}, hasNextPage:false, isFetchingNextPage:false}),
  Box:box, Text:box, Icon:noop, Icons:{}, IconButton:box, Line:noop, Spinner:noop, SequenceCard:()=>React.createElement('i', {'data-skeleton':true}),
  PageHero:noop, PageHeroEmpty:box, PageHeroSection:box, ContainerColor:()=>'', config:{space:{S300:3,S500:5},radii:{R400:4}}, toRem:x=>x,
  ScrollTopContainer:box, SearchFilters:noop, VirtualTile:box, SearchResultGroup:()=>React.createElement('b',null,'CACHED RESULT'),
  SearchInput:({searchInputRef})=>React.createElement('input',{ref:searchInputRef}),
};
const module={exports:{}};
vm.runInNewContext(ts.transpileModule(declarations.map(n=>n.getText(ast)).join('\n'),{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS}}).outputText,{...scope,module,exports:module.exports});
const Search = module.exports.MessageSearch;
let exposed = false;
function Parent() {
  const ref=React.useRef(null);
  // Folds Scroll exposes its ref after the child has mounted. Cached history
  // must remeasure rather than wait for a nonexistent query transition.
  React.useEffect(()=>{ref.current=element;exposed=true;},[]);
  return React.createElement(Search,{rooms:['!a'],defaultRoomsFilterName:'Home',scrollRef:ref});
}
const history=router.createMemoryRouter([{path:'/home/search',element:React.createElement(Parent)}],{initialEntries:['/home/search?term=needle']});
let tree;
await act(async()=>{tree=TestRenderer.create(React.createElement(router.RouterProvider,{router:history}),{createNodeMock:n=>n.type==='input'?input:null});});
assert.equal(exposed,true); assert.equal(input.value,'needle');
assert.equal(tree.root.findAllByType('b').length,1,'cached result is visible after late Scroll ref exposure');
await act(async()=>history.navigate('/home/search?term=other'));
assert.equal(input.value,'other','history restores the visible query input');
act(()=>tree.unmount());history.dispose();
console.log('PASS actual MessageSearch with real virtualizer: cached history/late Scroll ref renders results and restores term');
