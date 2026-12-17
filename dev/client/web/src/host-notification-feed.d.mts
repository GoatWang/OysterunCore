export function createHostNotificationFeedController(input: {
  pathname: string;
  payloadType: string;
  onPayload: (payload: Record<string, unknown>) => void;
  onOpen?: () => void;
  getToken: () => string | undefined;
  getManagedHostStatus?: () => Record<string, unknown>;
  waitForManagedHostAvailability?: () => Promise<boolean>;
}): {
  connect(): boolean;
  disconnect(): void;
  close(): void;
  handleManagedHostStatus(status: Record<string, unknown>): void;
  status(): Record<string, unknown>;
};
