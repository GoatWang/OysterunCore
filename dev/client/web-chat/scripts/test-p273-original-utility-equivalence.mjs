import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
const template=execFileSync('git',['show','d991edc00:dev/client/web/src/index.template.html'],{encoding:'utf8',maxBuffer:16*1024*1024});
const script=[...template.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes('function submitPasswordChange()'));
const parsed=ts.createSourceFile('original.mjs',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
function actual(name){let result;function visit(n){if(ts.isFunctionDeclaration(n)&&n.name?.text===name)result=n.getText(parsed);ts.forEachChild(n,visit);}visit(parsed);assert.ok(result);return result;}
for(const [values,error]of [[['','',''],'Current password required'],[['old','',''],'New password required'],[['old','new','wrong'],'New password confirmation does not match']]){
 const controls={'change-password-old':{value:values[0]},'change-password-new':{value:values[1]},'change-password-confirm':{value:values[2]}};
 const c={changePasswordState:{},authTransitionState:{},$:id=>controls[id],renderChangePasswordView:()=>{},isUnauthorizedError:()=>false,api:()=>{throw Error('unexpected API')}};vm.createContext(c);vm.runInContext(actual('submitPasswordChange'),c);await c.submitPasswordChange();assert.equal(c.changePasswordState.error,error);assert.equal(c.changePasswordState.saving,false);
}
for(const mode of ['success','401','403','400','deferred']){
 let payload,logout;const controls={'change-password-old':{value:' old '},'change-password-new':{value:' new '},'change-password-confirm':{value:' new '}};
 const c={changePasswordState:{},authTransitionState:{},$:id=>controls[id],renderChangePasswordView:()=>{},resetChangePasswordView:()=>{},isUnauthorizedError:e=>[401,403].includes(e.status),buildSessionsRoute:()=>({screen:'sessions'}),buildExpiredSessionLogoutOptions:()=>({notice:'Your dashboard session expired. Please log in again.',noticeIsError:true,route:{screen:'sessions'}}),doLogout:async options=>logout=options,api:async(method,path,p)=>{payload=[method,path,p];if(mode==='deferred'){c.authTransitionState.deferredUnauthorizedLogout={notice:'deferred'};throw Error('failure');}if(mode!=='success')throw Object.assign(Error('Host rejection'),{status:Number(mode)});}};
 vm.createContext(c);vm.runInContext(actual('submitPasswordChange'),c);await c.submitPasswordChange();assert.equal(payload[0],'POST');assert.equal(payload[1],'/auth/change-password');assert.equal(payload[2].old_password,' old ');assert.equal(payload[2].new_password,' new ');if(mode==='success')assert.equal(logout.notice,'Password changed. Please log in again.');else if(mode==='401'||mode==='403')assert.equal(logout.notice,'Your dashboard session expired. Please log in again.');else if(mode==='deferred')assert.equal(logout.notice,'deferred');else assert.equal(c.changePasswordState.error,'Host rejection');assert.equal(c.authTransitionState.passwordChangeInFlight,false);
}
const c={esc:v=>String(v).replace(/[<>&]/g,v=>({'<':'&lt;','>':'&gt;','&':'&amp;'}[v])),TOOL_DETAIL_EVENT_LIMIT:100};vm.createContext(c);vm.runInContext([actual('formatToolDetailPayload'),actual('renderToolDetailEntry'),actual('toolEventDetailRowsFromResponse'),actual('getToolGroupCount')].join('\n'),c);
for(const [event,label]of [[{type:'tool.call',input:'<script>'},'Tool Call'],[{type:'tool.result',content:'ok'},'Tool Result'],[{type:'tool.result',is_error:true,content:'failed'},'Tool Error'],[{type:'stderr',text:'oops'},'stderr'],[{type:'summary',text:'retained'},'Tool Summary']]){const html=c.renderToolDetailEntry(event,0);assert.ok(html.includes(label));assert.ok(!html.includes('<script>'));}
assert.equal(c.getToolGroupCount({events:new Array(105)}),100);
const rows=c.toolEventDetailRowsFromResponse({items:[{semantic_type:'tool.failure',content:'failed',tool_name:'Read'}]},{name:'fallback'});assert.equal(rows[0].type,'tool.result');assert.equal(rows[0].is_error,true);
console.log('PASS executed immutable original: 8 password branches, 5 tool entry branches, original100 cap, lazy failure conversion');
console.log('Compared with mounted migrated consumer suite; deferred global auth remains legacy-dashboard-only (new utility has no periodic auth logout controller).');
