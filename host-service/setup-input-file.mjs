import { resolveHostStorage } from "./storage-layout.mjs";
import { validateSelfHostedConfig } from "./self-hosted.mjs";
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const validator=fileURLToPath(new URL('../tool_scripts/oysterun_setup_input.sh',import.meta.url));
const hasText=value=>typeof value==='string' && Boolean(value.trim());
const fields=['display_name','default_browse_root','dashboard_password','daily_telemetry_enabled','self_hosted_url','self_hosted_sites_url'];
function objectFile(file) {
  if (!fs.existsSync(file)) return {};
  try {const value=JSON.parse(fs.readFileSync(file,'utf8'));if(value && typeof value==='object' && !Array.isArray(value))return value;} catch {}
  throw new Error('Existing configuration is invalid JSON; preserve it before retrying');
}
function ready(raw) {
  const port=Number(raw.port);
  // P848: Local-first readiness requires local port, Host password, and Default Browse Root.
  // Remote access / Managed Tunnel is optional and decoupled from local readiness.
  return Number.isInteger(port)&&port>0&&port<=65535&&hasText(raw.dashboard_password_hash)&&hasText(raw.default_browse_path);
}
function validateValues(values) {
  if (values.daily_telemetry_enabled!==undefined && !['true','false'].includes(values.daily_telemetry_enabled)) throw new Error('Setup telemetry consent must be true or false');
  if (values.default_browse_root) {
    if (!path.isAbsolute(values.default_browse_root)) throw new Error('Setup Browse Root must be absolute');
    let directory=false;try{directory=fs.statSync(values.default_browse_root).isDirectory();}catch{}
    if (!directory) throw new Error('Setup Browse Root must be an existing directory');
  }
  if (values.self_hosted_url !== undefined || values.self_hosted_sites_url !== undefined) {
    validateSelfHostedConfig({
      self_hosted_url: values.self_hosted_url,
      self_hosted_sites_url: values.self_hosted_sites_url,
    });
  }
}
// All checks apply to the bytes actually consumed, never to an earlier path read.
export function parseSetupInputSnapshot(bytes,{configDir}) {
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new Error('Setup input must be UTF-8 text without NULs');}
  if (text.includes('\0')) throw new Error('Setup input must be UTF-8 text without NULs');
  const values={};
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const index=line.indexOf('='),key=line.slice(0,index);
    if(index<0||!fields.includes(key)||Object.hasOwn(values,key))throw new Error('Invalid setup input format');
    values[key]=line.slice(index+1);
  }
  validateValues(values);
  const layout=resolveHostStorage(configDir);
  const raw={...objectFile(layout.path('config.json')),...(layout.version===2?objectFile(path.join(configDir,'credentials/dashboard.json')):{})};
  if (!ready(raw)) {
    const missing=[];
    if(!hasText(raw.display_name)&&!hasText(values.display_name))missing.push('display_name');
    if(!hasText(raw.default_browse_path)&&!hasText(values.default_browse_root))missing.push('default_browse_root');
    if(!hasText(raw.dashboard_password_hash)&&!hasText(values.dashboard_password))missing.push('dashboard_password');
    if(!(typeof raw.daily_telemetry_enabled==='boolean'&&hasText(raw.daily_telemetry_consent_recorded_at))&&values.daily_telemetry_enabled===undefined)missing.push('daily_telemetry_enabled');
    if(missing.length)throw new Error(`No interactive terminal (TTY) detected. Missing onboarding inputs: ${missing.join(' ')}. Resume the same command from a terminal or with --setup-input-file /absolute/private-file (chmod 600, with display_name, default_browse_root, dashboard_password, daily_telemetry_enabled=true|false; over SSH use ssh -t)`);
  }
  return values;
}
function rootSnapshot(fd,uid) {
  const stat=fs.fstatSync(fd);
  // A public user's own pipe/file cannot manufacture invoking-root authority.
  // Linux pipefs identity and read-only flags exclude named FIFOs and write ends.
  if(process.platform!=='linux'||uid<=0||!stat.isFIFO()||stat.uid!==0||(stat.mode&0o777)!==0o600)throw new Error('Internal setup input requires an invoking-root anonymous read pipe');
  if(!/^pipe:\[\d+\]$/.test(fs.readlinkSync(`/proc/self/fd/${fd}`)))throw new Error('Internal setup input is not anonymous');
  const flags=fs.readFileSync(`/proc/self/fdinfo/${fd}`,'utf8').match(/^flags:\s*([0-7]+)$/m);
  if(!flags||(Number.parseInt(flags[1],8)&3)!==0)throw new Error('Internal setup input pipe must be read-only');
  const bytes=fs.readFileSync(fd),end=bytes.indexOf(10);
  if(end<0||bytes.subarray(0,end).toString('ascii')!==`oysterun-root-setup-v1:${uid}`)throw new Error('Internal setup input does not match the actual target UID');
  return bytes.subarray(end+1);
}
export function readSetupInputFile({file='',configDir,unattended=false,uid=process.getuid()}) {
  const inherited=process.env.OYSTERUN_SETUP_INPUT_FD;
  if(inherited!==undefined) {
    if(!file||!path.isAbsolute(file)||!/^\d+$/.test(inherited)||Number(inherited)<3)throw new Error('Invalid internal setup input descriptor');
    return parseSetupInputSnapshot(rootSnapshot(Number(inherited),uid),{configDir});
  }
  if(process.env.OYSTERUN_SETUP_INPUT_NEXT_FD!==undefined)throw new Error('Internal setup input handoff requires an invoking-root pipe');
  if(!file&&!unattended)return {};
  if(!file) {
    const checked=spawnSync('/bin/bash',['-c','source "$1"; setup_input_validate "" "$2" "$3"','setup-input',validator,String(uid),configDir],{encoding:'utf8'});
    if(checked.error||checked.status!==0)throw new Error(checked.stderr?.trim()||'Setup input validation failed');
    return {};
  }
  if(!path.isAbsolute(file)||fs.realpathSync(file)!==path.resolve(file))throw new Error('Setup input must be an absolute regular file without symlinks');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.uid!==uid||![0o400,0o600].includes(stat.mode&0o7777))throw new Error('Setup input must belong to the target user and have private permissions (0600 or 0400)');
    return parseSetupInputSnapshot(fs.readFileSync(fd),{configDir});
  } finally {fs.closeSync(fd);}
}
export function applySetupInput(opts,values,raw={}) {
  if(!opts.setupInputFile)return;
  validateValues(values);
  opts.nonInteractive=true;
  if(!hasText(raw.display_name)&&opts.displayName===undefined&&values.display_name!==undefined)opts.displayName=values.display_name;
  if(!hasText(raw.default_browse_path)&&opts.defaultBrowseRoot===undefined&&values.default_browse_root!==undefined)opts.defaultBrowseRoot=values.default_browse_root;
  if(!hasText(raw.dashboard_password_hash)&&opts.hostPassword===undefined&&opts.dashboardPassword===undefined&&values.dashboard_password!==undefined)opts.hostPassword=values.dashboard_password;
  if(values.daily_telemetry_enabled!==undefined&&!(typeof raw.daily_telemetry_enabled==='boolean'&&hasText(raw.daily_telemetry_consent_recorded_at)))opts.setupTelemetryConsent=values.daily_telemetry_enabled==='true';
  if(opts.selfHostedUrl===undefined&&hasText(values.self_hosted_url))opts.selfHostedUrl=values.self_hosted_url.trim();
  if(opts.selfHostedSitesUrl===undefined&&hasText(values.self_hosted_sites_url))opts.selfHostedSitesUrl=values.self_hosted_sites_url.trim();
}
