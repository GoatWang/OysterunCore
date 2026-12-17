import { useSyncExternalStore } from 'react';
import {
  getOysterunCurrentHostSessionName,
  subscribeOysterunSessionData,
} from './OysterunHostClient';

const subscribe = (onChange: () => void) => subscribeOysterunSessionData(() => onChange());

/** P506 G6: the shown Session's name, updated when it is renamed anywhere. */
export function useOysterunCurrentHostSessionName(): string | undefined {
  return useSyncExternalStore(subscribe, getOysterunCurrentHostSessionName);
}
