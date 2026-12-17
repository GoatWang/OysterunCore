export function deriveSessionSwitcherViewportBounds(input: {
  viewport?: { offsetTop?: number; height?: number } | null;
  innerHeight: number;
  headerHeight?: number;
  bottomObstructionHeight?: number;
}): { top: number; height: number; bottomInset: number };

export function hasOtherUnreadSession(input: {
  previews?: Array<{
    session_id?: string;
    has_unread_completed_message?: boolean;
  }>;
  currentSessionId: string;
}): boolean;

export function assertSessionSwitcherProjection<T>(value: T): T;
