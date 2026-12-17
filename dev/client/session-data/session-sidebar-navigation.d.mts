export const SESSION_SIDEBAR_STOPPED_GROUP_KEY: string;
export type SessionSidebarItem = {
  key: string;
  type: 'blockHeader' | 'tile' | 'group' | 'session';
  groupKey?: string;
  row?: number;
  column?: number;
  expanded?: boolean;
  stoppedGroup?: boolean;
  stopped?: boolean;
};
export type SessionSidebarDecision = {
  focus?: string;
  activate?: string;
  toggle?: string;
  blur?: boolean;
  expandStopped?: boolean;
};
export function sessionSidebarKeyDecision(input: {
  items: SessionSidebarItem[];
  focusedKey: string;
  key: string;
  meta?: boolean;
}): SessionSidebarDecision | null;
export function sessionSidebarEntryKey(input: {
  items: SessionSidebarItem[];
  currentKey?: string;
  currentGroupKey?: string;
}): string | null;
export function sessionSidebarFocusAfterChange(input: {
  previousItems: SessionSidebarItem[];
  items: SessionSidebarItem[];
  focusedKey: string;
}): string | null;
export function holdSessionSidebarOrder<T>(rows: T[], order?: string[], idOf?: (row: T) => string): T[];
export function sessionSidebarFocusHoldsOrder(input: { fromPointer: boolean }): boolean;
export function createSessionSidebarFocusOrigin(windowMs?: number): {
  pointer(now?: number): void;
  keyboard(): void;
  consume(now?: number): boolean;
  current(): boolean;
};
