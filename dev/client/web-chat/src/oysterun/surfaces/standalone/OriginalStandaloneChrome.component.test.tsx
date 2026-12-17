import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {act} from 'react-dom/test-utils';
import {MemoryRouter} from 'react-router-dom';
import {OriginalStandaloneChrome} from './OriginalStandaloneChrome';
test('actual mounted original standalone chrome starts connection controller and preserves SVG controls',async()=>{
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);let closed=false;
 await act(async()=>{root.render(<MemoryRouter><OriginalStandaloneChrome screen="browser" browser={{loading:false,unavailable:false,index:0,length:1,shareTarget:'/sites/fixture/',previous(){},next(){},share(){},leave(){closed=true;}}}/></MemoryRouter>);});
 assert.equal(host.querySelector('[aria-label="Previous browser page"]')?.textContent,'←');assert.equal(host.querySelector('[aria-label="Next browser page"]')?.textContent,'→');assert.equal(host.querySelectorAll('.browser-titlebar-icon').length,2);assert.equal(host.querySelector('button[aria-label="Previous browser page"]')?.hasAttribute('disabled'),true);assert.equal(host.querySelector('button[aria-label="Copy browser link"]')?.hasAttribute('disabled'),false);
 await act(async()=>{(host.querySelector('button[aria-label="Close browser"]') as HTMLElement).click();});assert.equal(closed,true);
 // P421: Web has no bottom tabs or ☰ menu; it starts with the sidebar toggle (inside the Session shell).
 await act(async()=>{root.render(<MemoryRouter><OriginalStandaloneChrome screen="web"/></MemoryRouter>);});assert.equal(host.querySelector('#tab-web'),null);assert.equal(host.querySelector('[aria-label="Open menu"]'),null);assert.doesNotMatch(host.textContent || '',/Configured websites from this Host/);const title=host.querySelector<HTMLElement>('[data-oysterun-page-title="chat"]');assert.equal(title?.textContent,'Web');assert.equal(title?.style.fontSize,'calc(16px - 0.125rem)');
 await act(async()=>root.unmount());host.remove();
});
