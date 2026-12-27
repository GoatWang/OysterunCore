export class ManagedHostBrowserConnection {
  start(): Promise<void> | null;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  status(): Record<string, unknown>;
  close(): Promise<void>;
  setTicketProvider(ticketProvider: ManagedHostTicketProvider | null): void;
  subscribeStatus(
    listener: (status: Record<string, unknown>) => void,
    options?: { includeSelectedWebRtcPath?: boolean }
  ): () => void;
}

export class DirectHostBrowserConnection {
  start(): null;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  status(): Record<string, unknown>;
  close(): Promise<void>;
  subscribeStatus(
    listener: (status: Record<string, unknown>) => void,
    options?: { includeSelectedWebRtcPath?: boolean }
  ): () => void;
}

export type ManagedHostTicketProvider = (input: {
  configuration: Record<string, unknown>;
  connectionAttemptId: string;
  dtlsFingerprintSha256: string;
  signal?: AbortSignal | null;
}) => Promise<{
  credential: string;
  client_authority_kind: "app_installation" | "host_owner_browser";
}>;

export function classifyManagedHostBrowserOrigin(value?: string | URL): {
  kind: "managed_endpoint" | "direct_host";
  managed_transport_enabled: boolean;
};
export type ManagedWebRtcSelectedPath =
  | "lan"
  | "stun_direct"
  | "turn_udp"
  | "turn_tcp_tls"
  | "ipv6";
export function normalizeManagedWebRtcSelectedPath(
  value: unknown
): ManagedWebRtcSelectedPath | null;
export function readManagedWebRtcSelectedPath(
  hostStatus: unknown,
  connectionId: string
): ManagedWebRtcSelectedPath | null;
export function getManagedHostBrowserConnection():
  | ManagedHostBrowserConnection
  | DirectHostBrowserConnection;
export function configureManagedHostTicketProvider(
  ticketProvider: ManagedHostTicketProvider | null
): void;
export function startManagedHostConnection(): Promise<void> | null;
export function recordManagedHostMatrixSyncDiagnostic(
  event: Record<string, unknown>
): boolean;
export function recordSessionSetupProviderCheckDiagnostic(
  event: Record<string, unknown>
): void;
export function recordManagedHostBrowserDiagnostic(
  event: Record<string, unknown>
): void;
export function getManagedHostAuthTokenState(): "bearer" | "cookie" | "absent";
export function getManagedHostConfirmedAuthState(): {
  authenticated: boolean;
  auth_epoch: number;
  token_state: "bearer" | "cookie" | "absent";
};
export function setManagedHostConfirmedAuthentication(
  authenticated: boolean,
  options?: { authEpoch?: number | null; closeExistingPeer?: boolean }
): {
  authenticated: boolean;
  auth_epoch: number;
  token_state: "bearer" | "cookie" | "absent";
};
export function refreshManagedHostAuthentication(): Promise<void>;
export function managedHostFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { onDispatch?: (pathKind: string) => void; bootstrapOnly?: boolean }
): Promise<Response>;
export function managedRequest(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response>;
export type ManagedBlobUploadInit = Omit<RequestInit, "body"> & {
  body: Blob | ArrayBuffer | Uint8Array | FormData;
  onProgress?: ((progress: { loaded: number; total: number }) => void) | null;
};
export function managedBlobUpload(
  input: RequestInfo | URL,
  init: ManagedBlobUploadInit
): Promise<Response>;
export function managedBlobDownload(
  input: RequestInfo | URL,
  init?: RequestInit,
  options?: { photoRead?: boolean }
): Promise<Response>;
export function managedMediaObjectUrl(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<{ blob: Blob; url: string; revoke(): void }>;
export const OYSTERUN_MANAGED_REMOTE_REVOKED_EVENT: string;
export function normalizeTrustedManagedCloudStage(
  rawStage: unknown
): "prod" | "beta" | "dev" | null;
export function isTrustedManagedCloudApiOrigin(
  rawUrl: string,
  options?: { managedDomain?: string | null }
): boolean;
export function readTrustedDocumentManagedHostIdentity(options?: {
  documentObj?: Document | null;
  origin?: string | null;
  managedDomain?: string | null;
}): {
  host_id: string;
  cloud_api_url: string;
  cloud_api_stage: "prod" | "beta" | "dev";
} | null;
export function ensureManagedHostBrowserConnectionActive():
  | ManagedHostBrowserConnection
  | DirectHostBrowserConnection;
export function invalidateManagedHostAvailabilityProbes(): void;
export function waitForManagedHostAvailability(): Promise<boolean>;
export function getManagedHostPresenceConfiguration(): {
  host_id: string;
  cloud_api_url: string;
  cloud_api_stage: string;
  route_token: string;
} | null;
export function getManagedHostCloudIdentity(): {
  host_id: string;
  cloud_api_url: string;
  cloud_api_stage: string;
  route_token?: string;
} | null;
export function closeManagedHostBrowserConnection(): Promise<void>;
export function getManagedHostConnectionStatus(): Record<string, unknown>;
export function subscribeManagedHostConnectionStatus(
  listener: (status: Record<string, unknown>) => void,
  options?: { includeSelectedWebRtcPath?: boolean }
): () => void;
