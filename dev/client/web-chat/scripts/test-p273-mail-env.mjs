import {JSDOM} from 'jsdom';
import {setFileScope} from '@vanilla-extract/css/fileScope';
const dom = new JSDOM('<!doctype html><html><body></body></html>',{url:'https://host.example/app/mail',pretendToBeVisual:true});
for(const name of ['window','document','Element','HTMLElement','DOMParser','Event','MouseEvent','KeyboardEvent','navigator','localStorage','sessionStorage']) Object.defineProperty(globalThis,name,{configurable:true,value:dom.window[name]});
window.fetch=globalThis.fetch;
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
setFileScope('src/oysterun/surfaces/mail/MailSurface.tsx','cinny');
