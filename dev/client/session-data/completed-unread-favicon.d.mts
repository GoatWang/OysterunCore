export const OYSTERUN_COMPLETED_UNREAD_FAVICON_PATH: string;

type UnreadPreview = {
  session_id?: string;
  has_unread_completed_message?: boolean;
  latest_completed_stream_seq?: number;
};

export type UnreadFaviconCoordinator = {
  setFocused(value: boolean): Promise<void>;
  read(): Promise<{ otherTabFocused: boolean; seen: Map<string, number> }>;
  markSeen(entries: ReadonlyArray<{ session_id: string; stream_seq: number }>): Promise<void>;
  subscribe(listener: () => void): () => void;
};

export function unreadCompletedReplies(
  previews?: ReadonlyArray<UnreadPreview>
): Array<{ session_id: string; stream_seq: number }>;

export function decideOysterunUnreadFavicon(input: {
  decorationReady: boolean;
  previews?: ReadonlyArray<UnreadPreview>;
  seen?: Map<string, number>;
  oysterunFocused: boolean;
}): boolean | null;

export function createOysterunUnreadFaviconController<
  Snapshot extends { decoration_status?: string; previews?: ReadonlyArray<UnreadPreview> }
>(input: {
  coordinator: UnreadFaviconCoordinator;
  getSnapshot: () => Snapshot;
  subscribe: (listener: (snapshot: Snapshot) => void) => () => void;
  apply: (displayed: boolean) => void;
  refreshOnFocus?: () => void;
  documentRef?: Document;
  windowRef?: Window;
  now?: () => number;
  setTimeoutImpl?: (callback: () => void, ms: number) => unknown;
  clearTimeoutImpl?: (timer: unknown) => void;
  holdMs?: number;
}): { start(): void; stop(): void; recompute(): void; sync(): Promise<void> };

export function renderCompletedUnreadFavicon(
  size: 16 | 32,
  input?: {
    ImageConstructor?: new () => {
      src: string;
      decode(): Promise<void>;
    };
    documentRef?: Document;
    logoPath?: string;
  }
): Promise<string>;
