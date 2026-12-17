// Fresh setup refreshes a provider model catalog before it registers with Cloud
// (host-service/setup-provider-model-defaults.mjs, P126 amendment 2026-10-09).
// Setup journeys that are not about provider presence put this synthetic Codex
// first on PATH. It speaks the app-server JSON-RPC lines discovery uses and
// never contacts a provider.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeFakeCodexProvider(root) {
  const bin = join(root, "provider-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex"), `#!${process.execPath}
import readline from 'node:readline';
if(process.argv.includes('--version')){console.log('codex-cli synthetic');process.exit(0);}
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;const result=m.method==='model/list'?{data:[{id:'synthetic-model',label:'Synthetic',reasoningEffortOptions:['medium'],defaultReasoningEffort:'medium',isDefault:true}],nextCursor:null}:{};console.log(JSON.stringify({id:m.id,result}));});
`, { mode: 0o700 });
  return bin;
}

// `oysterun onboard` puts the running Node's folder first on PATH for setup
// (host-service/onboard.mjs). A real provider CLI installed beside that Node
// would then win over the fake. Add this to a test's NODE_OPTIONS preload so
// setup stays on the fixture PATH and a test never starts a real provider.
export const DROP_NODE_FOLDER_FROM_PATH = `process.env.PATH=String(process.env.PATH).split(':').filter(d=>d!==process.execPath.slice(0,process.execPath.lastIndexOf('/'))).join(':');`;
