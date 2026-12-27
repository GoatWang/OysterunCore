export type HostNotificationFeedGuardContext = {
  generation: number;
  isCurrent: () => boolean;
};

export function createHostNotificationFeedController(input: {
  pathname: string;
  payloadType: string;
  onPayload: (payload: Record<string, unknown>) => void;
  onOpen?: () => void;
  onBeforeReconnect?: (
    context: HostNotificationFeedGuardContext
  ) => Promise<unknown> | unknown;
  onBeforeReconnectDecision?: (
    decision: unknown,
    context: HostNotificationFeedGuardContext
  ) => void;
  getToken: () => string | undefined;
  getManagedHostStatus?: () => Record<string, unknown>;
  waitForManagedHostAvailability?: () => Promise<boolean>;
}): {
  connect(): boolean;
  disconnect(): void;
  resume(): boolean;
  resetCursor(): void;
  close(): void;
  handleManagedHostStatus(status: Record<string, unknown>): void;
  status(): Record<string, unknown>;
};
