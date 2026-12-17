import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
const source=fileURLToPath(new URL('../static/site_source/downloads/install.sh',import.meta.url));
const helper=fs.readFileSync(new URL('./oysterun_setup_input.sh',import.meta.url),'utf8').split('\n').slice(1).join('\n');
const begin='# BEGIN generated setup input validation',end='# END generated setup input validation';
const text=fs.readFileSync(source,'utf8');
if(!text.includes(begin)||!text.includes(end))throw Error('Missing installer setup input markers');
fs.writeFileSync(source,text.slice(0,text.indexOf(begin))+begin+'\n'+helper+end+text.slice(text.indexOf(end)+end.length));
