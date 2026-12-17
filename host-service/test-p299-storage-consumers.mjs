// P452: the production-isolation guard runs before any Host module is imported.
import "./production-isolation-test-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

for (const scenario of ["legacy", "fresh", "migrated"]) {
  test(`AT02/AT08/AT09 real shared stores retain rows across ${scenario} storage and latest-write reversal`, (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "p299-consumers-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const script = `
      import assert from 'node:assert/strict';
      import {existsSync,readFileSync,statSync} from 'node:fs';
      import {join} from 'node:path';
      import {writeAtomicJsonFile} from './host-service/atomic-file.mjs';
      import {initializeHostStorage,migrateHostStorage,rollbackHostStorage} from './host-service/storage-migration.mjs';
      import {hostStoragePath} from './host-service/storage-layout.mjs';
      const root=process.env.OYSTERUN_CONFIG_DIR, scenario=${JSON.stringify(
        scenario
      )};
      const binding={stack:'p299-consumers',port:18791}, options={binding,assertQuiescent:()=>{}};
      if(scenario==='fresh') initializeHostStorage(root,{binding});
      writeAtomicJsonFile(hostStoragePath(root,'config.json'),{port:18791,default_browse_path:root});
      const {MailStore}=await import('./host-service/mail-store.mjs');
      const {SchedulerStore}=await import('./host-service/scheduler-store.mjs');
      const {VoiceInputUsageStore}=await import('./host-service/voice-input-usage-store.mjs');
      const {SessionNameCounterStore}=await import('./host-service/session-name-counter-store.mjs');
      const {TranscriptStore}=await import('./host-service/transcript-store.mjs');
      const {TelegramMediaTransactionStore}=await import('./host-service/telegram-media.mjs');
      const {saveValidatedVoiceInputToken,readVoiceInputPrivateSettings}=await import('./host-service/voice-input-service.mjs');
      saveValidatedVoiceInputToken(root,{token:'synthetic-voice-before',sampleExact:true});
      const open=()=>[new MailStore(),new SchedulerStore(),new VoiceInputUsageStore(),new SessionNameCounterStore(),new TranscriptStore({logger:{log(){},warn(){},error(){}}})].map(store=>store.initialize());
      let stores=open(),db=stores[0].db;
      db.exec('CREATE TABLE p299_parity(id INTEGER PRIMARY KEY, body BLOB); INSERT INTO p299_parity VALUES(1,zeroblob(1048576));');
      const tableCounts=()=>Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(({name})=>[name,db.prepare('SELECT count(*) n FROM '+JSON.stringify(name)).get().n]));
      const before=tableCounts();
      for(const store of stores)(store.close ? store.close() : store.db.close());
      if(scenario==='migrated') migrateHostStorage(root,options);
      stores=open();db=stores[0].db;
      assert.equal(readVoiceInputPrivateSettings(root).openai_api_token,'synthetic-voice-before');
      saveValidatedVoiceInputToken(root,{token:'synthetic-voice-latest',sampleExact:true});
      assert.equal(statSync(hostStoragePath(root,'voice_input.local.json')).mode&0o777,0o600);
      assert.deepEqual(tableCounts(),before);
      assert.equal(db.prepare('SELECT length(body) n FROM p299_parity').get().n,1048576);
      assert.equal(statSync(hostStoragePath(root,'oysterun.sqlite')).mode&0o777,0o600);
      db.exec('INSERT INTO p299_parity VALUES(2,zeroblob(33))');
      for(const store of stores)(store.close ? store.close() : store.db.close());
      const telegram=new TelegramMediaTransactionStore();
      telegram.putSession('fixture',{pending:'ambiguous_partial_commit',sent:true});
      assert.equal(new TelegramMediaTransactionStore().getSession('fixture').pending,'ambiguous_partial_commit');
      if(scenario==='migrated'){
        rollbackHostStorage(root,options);
        assert.equal(readVoiceInputPrivateSettings(root).openai_api_token,'synthetic-voice-latest');
        stores=open();db=stores[0].db;
        assert.equal(db.prepare('SELECT count(*) n FROM p299_parity').get().n,2);
        for(const store of stores)(store.close ? store.close() : store.db.close());
        assert.equal(new TelegramMediaTransactionStore().getSession('fixture').pending,'ambiguous_partial_commit');
      }
    `;
    const result = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", script],
      {
        cwd: new URL("..", import.meta.url),
        env: { ...process.env, OYSTERUN_CONFIG_DIR: root },
        encoding: "utf8",
      }
    );
    assert.equal(result.status, 0, result.stderr + result.stdout);
  });
}
