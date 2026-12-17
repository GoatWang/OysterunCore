import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {createRoot} from 'react-dom/client';
import {act} from 'react-dom/test-utils';
import {createMemoryRouter,RouterProvider} from 'react-router-dom';
import { runOysterunBackKeyStep } from '../../OysterunAndroidBackKey';
import {MailSurface, type MailRuntime} from './MailSurface';
const fixture = (id='one') => ({id,title:'Task Mail <safe>',summary:'Summary',body_format:'markdown',body_markdown:'**Body**\n\n[Preview](/app/file-preview?path=/fixture.txt)',source_name:'P273 C',severity:'info',created_at:'2026-10-05T01:00:00Z',read_at:'',archived_at:'',tags:[],links:[]});
const settle=async()=>{await new Promise(resolve=>setTimeout(resolve,5));};
async function mount(path='/app/mail',override?: Partial<MailRuntime>) {
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
 const rows=new Map([['one',fixture()]]);const calls:string[]=[];const bulkBodies:{action:string,ids:string[]}[]=[];const failIds=new Set<string>();const notices:string[]=[];
 const runtime:MailRuntime={async request<T>(path,init){calls.push(`${init?.method || 'GET'} ${path}`);const id=path.split('/')[3];if(path === '/mail/items/bulk'){const {action,ids}=JSON.parse(String(init?.body));bulkBodies.push({action,ids});const results=ids.map((rowId:string)=>{const row=rows.get(rowId);if(!row||failIds.has(rowId)){if(row)rows.delete(rowId);return {id:rowId,ok:false,error:'Mail item not found',not_found:true};}if(action==='delete'){rows.delete(rowId);return {id:rowId,ok:true};}if(action==='read')row.read_at='read';if(action==='unread')row.read_at='';if(action==='archive')row.archived_at='archived';if(action==='unarchive')row.archived_at='';return {id:rowId,ok:true,mail:{...row}};});return {results,unread_count:[...rows.values()].filter(x=>!x.read_at&&!x.archived_at).length} as T;}
 if(path === '/mail/unread-count')return {unread_count:[...rows.values()].filter(x=>!x.read_at&&!x.archived_at).length} as T;
 if(path.startsWith('/mail/items?')){const filter=new URLSearchParams(path.split('?')[1]).get('filter');return {items:[...rows.values()].filter(x=>filter==='all'||(filter==='archived'?x.archived_at:!x.archived_at&&(filter!=='unread'||!x.read_at)))} as T;}
 if(init?.method==='DELETE'){rows.delete(id);return {} as T;} const item=rows.get(id);if(!item)return {mail:null} as T;
 if(init?.method==='POST'){if(path.endsWith('/unread'))item.read_at='';else if(path.endsWith('/read'))item.read_at='read';else if(path.endsWith('/unarchive'))item.archived_at='';else if(path.endsWith('/archive'))item.archived_at='archived';}return {mail:{...item}} as T;},copy:async()=>{},notice:(message)=>notices.push(message),internalBrowser:()=>false,openRichLink:async()=>{},...override};
 const router=createMemoryRouter([{path:'/app/mail/:mailId?',element:<MailSurface runtime={runtime}/>}],{initialEntries:[path]});
 await act(async()=>{root.render(<React.StrictMode><RouterProvider router={router}/></React.StrictMode>);await settle();});
 const click=async(selector:string)=>{const node=(selector.startsWith('[role="dialog"]') ? document : host).querySelector<HTMLElement>(selector);assert.ok(node,selector);await act(async()=>{node.click();await settle();});};
 return {host,router,calls,rows,notices,click,bulkBodies,failIds,close:async()=>{await act(async()=>root.unmount());host.remove();}};
}
test('mounted original Mail consumers: filters, markup escaping, menu mutations, auto-read detail and return',async()=>{
 const view=await mount('/app/mail?filter=unread');assert.match(view.host.textContent || '',/1 SHOWN · UNREAD/);assert.equal(view.host.querySelector('strong[title]')?.textContent,'Task Mail <safe>');
 await view.click('[data-mail-action="open"]');assert.match(view.host.textContent || '',/Email/);assert.ok(view.calls.includes('POST /mail/items/one/read'));assert.equal(view.host.querySelector('[data-oysterun-mail-detail-read]')?.getAttribute('data-oysterun-mail-detail-read'),'true');
 await view.click('#topbar-mail-actions-btn');await view.click('[data-mail-menu-item-action="unread"]');assert.equal(view.rows.get('one')?.read_at,'');
 await view.click('#topbar-back-btn');assert.equal(view.router.state.location.search,'?filter=unread');
 await view.click('.mail-row [data-mail-menu-action="open"]');await view.click('[data-mail-menu-item-action="archive"]');assert.match(view.host.textContent || '',/No unread mail/);
 await view.click('[data-mail-filter="archived"]');assert.match(view.host.textContent || '',/1 SHOWN · ARCHIVED/);
 await view.click('.mail-row [data-mail-menu-action="open"]');await view.click('[data-mail-menu-item-action="unarchive"]');assert.match(view.host.textContent || '',/No archived mail/);
 await view.click('[data-mail-filter="all"]');assert.match(view.host.textContent || '',/1 SHOWN · ALL/);await view.close();
});
test('mounted loading, list error, missing detail and superseded request',async()=>{
 let release:(value:unknown)=>void=()=>{};const pending=new Promise(resolve=>{release=resolve;});
 const view=await mount('/app/mail',{request:async()=>pending as never});assert.match(view.host.textContent || '',/Loading mail/);
 await act(async()=>{await view.router.navigate('/app/mail/missing');await settle();});
 await act(async()=>{release({items:[fixture()],mail:null});await settle();});assert.match(view.host.textContent || '',/Mail item not found/);await view.close();
 const error=await mount('/app/mail',{request:async()=>{throw new Error('Controlled Mail failure');}});assert.ok(error.notices.includes('Controlled Mail failure'));assert.match(error.host.textContent || '',/No inbox mail/);await error.close();
});
test('mounted dialog delete cancel/confirm, clipboard, history reload and HTML sandbox',async()=>{
 let copied='';const view=await mount('/app/mail',{copy:async value=>{copied=value;}});
 await view.click('.mail-row [data-mail-menu-action="open"]');await view.click('[data-mail-menu-item-action="copy"]');assert.equal(copied,'https://host.example/app/mail/one');
 await view.click('.mail-row [data-mail-menu-action="open"]');await view.click('[data-mail-menu-item-action="delete"]');await view.click('[role="dialog"] .btn-ghost');assert.equal(view.rows.size,1);
 await view.click('.mail-row [data-mail-menu-action="open"]');await view.click('[data-mail-menu-item-action="delete"]');await view.click('[role="dialog"] .btn-danger');assert.equal(view.rows.size,0);assert.ok(view.notices.includes('Mail item deleted.'));await view.close();
 const html=await mount('/app/mail/one',{request:async(path)=>path.includes('unread-count') ? {unread_count:0} as never : {mail:{...fixture(),read_at:'read',body_format:'html',body_html:'<p>HTML body</p>'}} as never});
 assert.equal(html.host.querySelector('iframe')?.getAttribute('sandbox'),'allow-same-origin allow-popups allow-popups-to-escape-sandbox');assert.match(html.host.querySelector('iframe')?.getAttribute('srcdoc') || '',/HTML body/);
 await act(async()=>{await html.router.navigate('/app/mail');await settle();});await act(async()=>{await html.router.navigate(-1);await settle();});assert.equal(html.host.querySelector('[data-oysterun-mail-detail-id]')?.getAttribute('data-oysterun-mail-detail-id'),'one');await html.close();
});

test('mounted committed Mail feed refreshes list/count and unsubscribes without re-reading detail',async()=>{
 let notify=()=>{};let stopped=0;
 const view=await mount('/app/mail',{subscribeMailChanges: listener=>{notify=listener;return()=>{stopped+=1;};}});
 view.rows.set('two',fixture('two'));
 await act(async()=>{notify();await settle();});assert.match(view.host.textContent || '',/2 SHOWN/);
 // P421: the sidebar block's Mail tile owns the unread count (test-p465); the page has no bottom tabs.
 assert.equal(view.host.querySelector('#mail-unread-badge'),null);
 await view.click('[data-mail-action="open"]');const before=view.calls.filter(call=>call==='POST /mail/items/one/read').length;
 await act(async()=>{notify();await settle();});assert.equal(view.calls.filter(call=>call==='POST /mail/items/one/read').length,before);
 await view.close();assert.ok(stopped>0);
});

test('mounted unknown-filter and malformed Host row follow original normalization',async()=>{
 const view=await mount('/app/mail?filter=unknown',{request:async path=> path.includes('unread-count') ? {unread_count:0} as never : {items:[{...fixture(),id:73},{...fixture(),title:99,summary:99}]} as never});
 assert.equal(view.router.state.location.search,'');assert.match(view.host.textContent || '',/1 SHOWN · INBOX/);assert.match(view.host.textContent || '',/Untitled mail/);assert.equal(view.host.querySelectorAll('.mail-row').length,1);await view.close();
});
test('mounted detail deletion replaces history with remembered original list filter',async()=>{
 const view=await mount('/app/mail?filter=all');await view.click('[data-mail-action="open"]');
 await view.click('#topbar-mail-actions-btn');await view.click('[data-mail-menu-item-action="delete"]');await view.click('[role="dialog"] .btn-danger');
 assert.equal(view.rows.size,0);assert.equal(view.router.state.location.pathname,'/app/mail');assert.equal(view.router.state.location.search,'?filter=all');assert.equal(view.router.state.historyAction,'REPLACE');await view.close();
});

test('mounted Mail presents original Host payload error without shared transport prefix',async()=>{
 const view=await mount('/app/mail/missing',{request:async()=>{throw Object.assign(new Error('Route C Host request failed 404: Mail item not found'),{status:404,data:{error:'Mail item not found'}});}});
 assert.ok(view.notices.includes('That mail item could not be found.'));assert.doesNotMatch(view.host.textContent || '',/Route C Host request failed/);await view.close();
});

test('missing detail keeps the original Mail actions chrome visible',async()=>{
 const view=await mount('/app/mail/missing',{request:async path=>path.includes('unread-count')?{unread_count:0} as never:{mail:null} as never});
 const actions=view.host.querySelector<HTMLButtonElement>('#topbar-mail-actions-btn');
 assert.ok(actions);assert.equal(actions.classList.contains('hidden'),false);assert.equal(actions.disabled,false);
 assert.equal(actions.dataset.mailId,'missing');await view.close();
});

// P587 (Owner-approved final design, posts/preview-mail-final-ui-20261116).
const threeMails=(view:Awaited<ReturnType<typeof mount>>)=>{
 view.rows.set('one',{...fixture('one'),title:'First'});
 view.rows.set('two',{...fixture('two'),title:'Second',read_at:'2026-10-05T02:00:00Z'});
 view.rows.set('three',{...fixture('three'),title:'Third'});
 view.rows.set('old',{...fixture('old'),title:'Archived one',archived_at:'2026-10-05T03:00:00Z'});
};
const reload=async(view:Awaited<ReturnType<typeof mount>>,path='/app/mail?filter=all')=>{await act(async()=>{await view.router.navigate(path);await settle();});await act(async()=>{await view.router.navigate('/app/mail');await settle();});};
const text=(host:HTMLElement,selector:string)=>host.querySelector(selector)?.textContent?.trim();
test('P587 Mail filters are underline tabs and unread mail shows an orange dot before a bold title',async()=>{
 const view=await mount('/app/mail');threeMails(view);await reload(view);
 const tabs=[...view.host.querySelectorAll<HTMLElement>('#mail-filter-bar [data-mail-filter]')];
 assert.deepEqual(tabs.map(tab=>[tab.className.split(' ')[0],tab.textContent?.trim(),tab.getAttribute('aria-selected')]),[['mail-filter-tab','Inbox','true'],['mail-filter-tab','Unread','false'],['mail-filter-tab','Archived','false'],['mail-filter-tab','All','false']]);
 assert.equal(view.host.querySelector('#mail-filter-bar .btn-soft'),null);
 const dots=[...view.host.querySelectorAll('.mail-row')].map(row=>[row.querySelector('strong[title]')?.textContent,Boolean(row.querySelector('strong .mail-row-unread-dot')),row.classList.contains('mail-row-unread')]);
 assert.deepEqual(dots,[['First',true,true],['Second',false,false],['Third',true,true]]);
 // The "Unread / Read" detail label stays.
 assert.deepEqual([...view.host.querySelectorAll('.mail-row-details span:last-child')].map(node=>node.textContent),['Unread','Read','Unread']);
 await view.close();
});
test('P587 Select mode: checkbox column beside the avatar, Select all = shown mail, bulk Mark read, Esc cancels',async()=>{
 const view=await mount('/app/mail');threeMails(view);await reload(view);
 assert.equal(view.host.querySelector('.mail-row-check'),null);
 await view.click('.mail-select-start');
 assert.equal(text(view.host,'.mail-select-count'),'0 selected');
 assert.equal(view.host.querySelectorAll('.mail-row-check').length,3);
 // The avatar stays an avatar; the checkbox is its own column, and the row ⋯ is hidden.
 assert.equal(view.host.querySelectorAll('.mail-row .mail-row-avatar').length,3);
 assert.ok([...view.host.querySelectorAll<HTMLElement>('.mail-row-actions')].every(node=>node.hidden));
 for(const button of view.host.querySelectorAll<HTMLButtonElement>('[data-mail-bulk-action]')) assert.equal(button.disabled,true);
 // A row click selects it instead of opening it.
 await view.click('.mail-row[data-mail-id="one"] .mail-row-main');
 assert.equal(view.router.state.location.pathname,'/app/mail');
 assert.equal(view.host.querySelector('.mail-row[data-mail-id="one"] .mail-row-check')?.getAttribute('aria-checked'),'true');
 assert.equal(text(view.host,'.mail-select-count'),'1 selected');
 await view.click('.mail-row[data-mail-id="one"] .mail-row-check');
 assert.equal(text(view.host,'.mail-select-count'),'0 selected');
 // Select all = the three shown Inbox mails, not the archived one.
 await view.click('.mail-select-topbar .mail-select-text-button:last-child');
 assert.equal(text(view.host,'.mail-select-count'),'3 selected');
 view.calls.length=0;
 await view.click('[data-mail-bulk-action="read"]');
 // P606: one request for the whole selection; only the unread ones are sent.
 assert.deepEqual(view.calls.filter(call=>call.startsWith('POST')),['POST /mail/items/bulk']);
 assert.deepEqual(view.bulkBodies,[{action:'read',ids:['one','three']}]);
 assert.ok(!view.calls.includes('GET /mail/unread-count'),'the unread count comes from the bulk response');
 assert.equal(view.host.querySelector('.mail-select-topbar'),null,'the action ends Select mode');
 assert.ok(view.notices.includes('3 Mail items updated.'));
 assert.equal(view.host.querySelectorAll('.mail-row-unread').length,0);
 await view.click('.mail-select-start');
 await act(async()=>{document.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape'}));await settle();});
 assert.equal(view.host.querySelector('.mail-select-topbar'),null);
 assert.equal(view.host.querySelector('.mail-row-check'),null);
 await view.close();
});
test('P587 bulk Archive, Unarchive in the Archived tab, and Delete with the existing confirmation',async()=>{
 const view=await mount('/app/mail');threeMails(view);await reload(view);
 await view.click('.mail-select-start');
 await view.click('.mail-row[data-mail-id="one"] .mail-row-check');await view.click('.mail-row[data-mail-id="two"] .mail-row-check');
 await view.click('[data-mail-bulk-action="archive"]');
 assert.equal(view.rows.get('one')?.archived_at,'archived');assert.equal(view.rows.get('two')?.archived_at,'archived');
 assert.deepEqual([...view.host.querySelectorAll('.mail-row')].map(row=>row.getAttribute('data-mail-id')),['three']);
 await view.click('[data-mail-filter="archived"]');
 await view.click('.mail-select-start');await view.click('.mail-select-topbar .mail-select-text-button:last-child');
 assert.equal(text(view.host,'.mail-select-count'),'3 selected');
 assert.equal(view.host.querySelector('[data-mail-bulk-action="archive"]'),null);
 assert.ok(view.host.querySelector('[data-mail-bulk-action="unarchive"]'));
 await view.click('[data-mail-bulk-action="delete"]');assert.equal(document.querySelector('[role="dialog"] h2')?.textContent,'Delete 3 Mail items?');await view.click('[role="dialog"] .btn-ghost');
 assert.equal(view.rows.size,4);
 assert.ok(view.host.querySelector('.mail-select-topbar'),'cancelled delete stays in Select mode');

 await view.click('[data-mail-bulk-action="delete"]');await view.click('[role="dialog"] .btn-danger');
 assert.deepEqual([...view.rows.keys()],['three']);assert.ok(view.notices.includes('3 Mail items deleted.'));
 assert.match(view.host.textContent || '',/No archived mail/);
 await view.close();
});
test('P606 bulk partial failure reports the failed count and the unread count from the Host',async()=>{
 const view=await mount('/app/mail');threeMails(view);await reload(view);
 view.failIds.add('three');
 await view.click('.mail-select-start');await view.click('.mail-select-topbar .mail-select-text-button:last-child');
 view.calls.length=0;
 await view.click('[data-mail-bulk-action="archive"]');
 assert.deepEqual(view.calls.filter(call=>!call.startsWith('GET /mail/items?')),['POST /mail/items/bulk']);
 assert.deepEqual(view.bulkBodies.at(-1),{action:'archive',ids:['one','two','three']});
 const failure=/Could not update 1 of 3 Mail items: That mail item could not be found\./;
 assert.ok(view.notices.some(notice=>failure.test(notice)) || failure.test(view.host.textContent || ''));
 // P606: the item deleted elsewhere leaves the list too; the other two are archived.
 assert.deepEqual([...view.host.querySelectorAll('.mail-row')].map(row=>row.getAttribute('data-mail-id')),[]);
 await view.close();
});
test('P606 bulk Delete and Archive remove the rows in one update, without a reload',async()=>{
 const view=await mount('/app/mail');threeMails(view);await reload(view);

 await view.click('.mail-select-start');
 await view.click('.mail-row[data-mail-id="one"] .mail-row-check');await view.click('.mail-row[data-mail-id="two"] .mail-row-check');
 view.calls.length=0;
 await view.click('[data-mail-bulk-action="delete"]');await view.click('[role="dialog"] .btn-danger');
 assert.deepEqual(view.calls,['POST /mail/items/bulk'],'one request, no list reload');
 assert.deepEqual([...view.host.querySelectorAll('.mail-row')].map(row=>row.getAttribute('data-mail-id')),['three']);
 await view.click('.mail-select-start');await view.click('.mail-row[data-mail-id="three"] .mail-row-check');
 view.calls.length=0;
 await view.click('[data-mail-bulk-action="archive"]');
 assert.deepEqual(view.calls,['POST /mail/items/bulk']);
 assert.deepEqual([...view.host.querySelectorAll('.mail-row')].map(row=>row.getAttribute('data-mail-id')),[],'archived rows leave the Inbox');
 await view.close();
});
test('P587 a long press on a mail (touch) enters Select mode with that mail selected',async()=>{
 const view=await mount('/app/mail');threeMails(view);await reload(view);
 const main=view.host.querySelector<HTMLElement>('.mail-row[data-mail-id="three"] .mail-row-main')!;
 const pointer=(type:string)=>Object.assign(new window.Event(type,{bubbles:true}),{pointerType:'touch',clientX:20,clientY:20});
 await act(async()=>{main.dispatchEvent(pointer('pointerdown'));await new Promise(resolve=>setTimeout(resolve,560));});
 assert.equal(text(view.host,'.mail-select-count'),'1 selected');
 await act(async()=>{view.host.querySelector('.mail-row[data-mail-id="three"]')!.dispatchEvent(pointer('pointerup'));await settle();});
 // The click that ends the press neither opens nor un-selects the mail.
 await view.click('.mail-row[data-mail-id="three"] .mail-row-main');
 assert.equal(view.router.state.location.pathname,'/app/mail');
 assert.equal(view.host.querySelector('.mail-row[data-mail-id="three"] .mail-row-check')?.getAttribute('aria-checked'),'true');
 await view.click('.mail-select-topbar .mail-select-text-button');
 assert.equal(view.host.querySelector('.mail-select-topbar'),null);
 await view.close();
});
test('P587 Mail avatars: Oysterun icon without a known Session or Scheduler',async()=>{
 const view=await mount('/app/mail');
 assert.deepEqual([...view.host.querySelectorAll('.mail-row-avatar')].map(node=>node.getAttribute('data-oysterun-mail-avatar')),['oysterun']);
 assert.equal(view.host.querySelector('.mail-row-avatar svg'),null,'the old envelope icon is gone');
 await view.close();
});

test('Android back dismisses Mail delete and keeps the current Mail', async () => {
  const view = await mount('/app/mail/one');
  await view.click('#topbar-mail-actions-btn');
  await view.click('[data-mail-menu-item-action="delete"]');
  const overlay = document.querySelector('[role="dialog"]');
  assert.ok(overlay);
  Object.assign(globalThis, { KeyboardEvent: window.KeyboardEvent });
  await act(async () => { await runOysterunBackKeyStep({ kind: 'close_overlay', overlay }); });
  assert.equal(document.querySelector('[role="dialog"]'), null);
  assert.equal(view.router.state.location.pathname, '/app/mail/one');
  assert.equal(view.rows.size, 1);
  await view.close();
});
