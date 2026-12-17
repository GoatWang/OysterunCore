export type OysterunActionMenuKind = 'message' | 'chat';

export function oysterunActionMenuAccessibility(kind: OysterunActionMenuKind): {
  'aria-label': string;
} {
  return { 'aria-label': kind === 'message' ? 'Message actions' : 'Chat actions' };
}
