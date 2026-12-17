// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
test('actual Swift Keychain result classifier distinguishes status without exposing data',{skip:process.platform!=='darwin'},()=>{
 const source=readFileSync(new URL('../dev/client/web-chat/ios/App/App/OysterunAppAttestPlugin.swift',import.meta.url),'utf8');
 const a=source.indexOf('    static func classifyDashboardTokenLoad('),b=source.indexOf('    private func keychainSet(',a);assert(a>=0);
 const dir=mkdtempSync(join(tmpdir(),'p270-native-'));
 try {
 const main=join(dir,'main.swift');writeFileSync(main,`import Foundation\nimport Security\nstruct Classifier {\n${source.slice(a,b)}\n}\nlet cases: [(OSStatus,String?,String)] = [(errSecSuccess,"private-secret","success_with_token"),(errSecSuccess,nil,"unexpected_error"),(errSecSuccess," ","unexpected_error"),(errSecItemNotFound,nil,"item_not_found"),(errSecInteractionNotAllowed,nil,"temporarily_unavailable"),(errSecNotAvailable,nil,"temporarily_unavailable"),(errSecAuthFailed,nil,"unexpected_error"),(OSStatus(-12345),nil,"unexpected_error")]\nfor (status,token,expected) in cases { precondition(Classifier.classifyDashboardTokenLoad(status:status,token:token)==expected) }\nprint("8 native classifications passed")\n`);
 const r=spawnSync('swift',[main],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/8 native classifications passed/);assert(!r.stdout.includes('private-secret'));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
