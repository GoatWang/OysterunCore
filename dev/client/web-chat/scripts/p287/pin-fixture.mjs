import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export function writePinFixture(root, dir, sourceRoot = root, browser = false) {
  const source = readFileSync(
    join(sourceRoot, 'src/app/features/room/message/Message.tsx'),
    'utf8'
  );
  const helpers = source.slice(
    source.indexOf('function getCurrentRoomPinnedEventIds'),
    source.indexOf('type MessageQuickReactionsProps')
  );
  const item = source.slice(
    source.indexOf('export const MessagePinItem'),
    source.indexOf('function RouteCMessageActions')
  );
  if (!helpers || !item) throw new Error('Pin source extraction boundary missing');
  const file = join(dir, 'pin.tsx');
  writeFileSync(
    file,
    `import React, {useContext,useRef,useState,useCallback,useEffect,createContext} from 'react';
 import {MenuItem,Text,Box,Spinner,Icon,Icons,as,color,config} from 'folds';
 import {MessageActionTrailing} from '${root}/src/app/features/room/message/MessageActionTrailing';
 import {AsyncStatus,useAsyncCallback} from '${root}/src/app/hooks/useAsyncCallback';
 type Room=any; type MatrixEvent=any; type RoomPinnedEventsEventContent={pinned:string[]}; type MessagePinAction='pin'|'unpin';
 const StateEvent={RoomPinnedEvents:'m.room.pinned_events'}; ${
   browser
     ? `import * as css from '${root}/src/app/features/room/message/styles.css';`
     : 'const css={MessageMenuItemText:undefined};'
 }
 const OYSTERUN_PIN_MENU_MIN_VISIBLE_PENDING_MS=500;
 const showOysterunShellNotice=(message)=>{(globalThis.p287Notices ||= []).push(message)};
 export const FixturePinContext=createContext<any>(null);
 const useMatrixClient=()=>useContext(FixturePinContext).mx;
 const useRoomPinnedEvents=()=>useContext(FixturePinContext).pinned;
 const getStateEvent=(room:any)=>({getContent:()=>({pinned:room.pinned})});
 ${helpers}
${item}`
  );
  return file;
}
