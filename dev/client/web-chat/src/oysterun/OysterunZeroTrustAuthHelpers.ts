/**
 * P851 Step 1: Shared zero-trust Host login & WebAuthn Passkey helpers.
 * Pure, framework-free utilities shared by OysterunHostAuthBoundary,
 * HostPreferencesSurface, and automated tests.
 */

export type HostZeroTrustLoginOptions = {
  zero_trust_host_login: boolean;
  host_name: string | null;
  passkey_available: boolean;
  passkey_count: number;
  passkey_rp_id: string | null;
  passkey_custom_handoff_url: string | null;
  phone_approval_available: boolean;
  phone_approval_count: number;
  password_login_available: boolean;
  account_login_available: boolean;
  provider: 'apple' | 'google' | null;
};

export function isLoopbackHostname(rawHostname: string | null | undefined): boolean {
  const host = String(rawHostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  if (host.endsWith('.localhost')) return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map((part) => Number.parseInt(part, 10));
    return parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  return false;
}

/**
 * Owner 2026-12-24 P851/P852 amendment:
 * Returns true iff rawUrl is an unencrypted http:// origin targeting a
 * non-loopback host (LAN IP, hostname, etc.). Loopback http:// (localhost,
 * 127.0.0.1, [::1]) and https:// return false (no security confirmation overlay).
 */
export function isNonLoopbackHttpUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:') return false;
    return !isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function isWebAuthnPasskeySupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (window.isSecureContext !== true) return false;
  return (
    typeof window.PublicKeyCredential === 'function' &&
    typeof navigator.credentials?.get === 'function' &&
    typeof navigator.credentials?.create === 'function'
  );
}

export function base64UrlToUint8Array(value: string): Uint8Array {
  const normalized = String(value || '')
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = window.atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function uint8ArrayToBase64Url(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

type ServerPublicKeyDescriptor = {
  id: string;
  type: PublicKeyCredentialType;
  transports?: AuthenticatorTransport[];
};

export function buildWebAuthnPublicKeyRequestOptions(raw: {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: ServerPublicKeyDescriptor[];
}): PublicKeyCredentialRequestOptions {
  return {
    challenge: base64UrlToUint8Array(raw.challenge),
    ...(raw.rpId ? { rpId: raw.rpId } : {}),
    ...(typeof raw.timeout === 'number' ? { timeout: raw.timeout } : {}),
    userVerification: raw.userVerification || 'required',
    ...(Array.isArray(raw.allowCredentials)
      ? {
          allowCredentials: raw.allowCredentials.map((cred) => ({
            type: cred.type || 'public-key',
            id: base64UrlToUint8Array(cred.id),
            ...(Array.isArray(cred.transports) ? { transports: cred.transports } : {}),
          })),
        }
      : {}),
  };
}

export function serializeWebAuthnAssertionCredential(credential: PublicKeyCredential): {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
  };
} {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: uint8ArrayToBase64Url(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: uint8ArrayToBase64Url(response.clientDataJSON),
      authenticatorData: uint8ArrayToBase64Url(response.authenticatorData),
      signature: uint8ArrayToBase64Url(response.signature),
      userHandle: response.userHandle ? uint8ArrayToBase64Url(response.userHandle) : null,
    },
  };
}

export function buildWebAuthnPublicKeyCreationOptions(raw: {
  challenge: string;
  rp: { name: string; id: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: PublicKeyCredentialParameters[];
  timeout?: number;
  attestation?: AttestationConveyancePreference;
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  excludeCredentials?: ServerPublicKeyDescriptor[];
}): PublicKeyCredentialCreationOptions {
  return {
    challenge: base64UrlToUint8Array(raw.challenge),
    rp: raw.rp,
    user: {
      id: base64UrlToUint8Array(raw.user.id),
      name: raw.user.name,
      displayName: raw.user.displayName,
    },
    pubKeyCredParams: raw.pubKeyCredParams,
    ...(typeof raw.timeout === 'number' ? { timeout: raw.timeout } : {}),
    attestation: raw.attestation || 'none',
    ...(raw.authenticatorSelection ? { authenticatorSelection: raw.authenticatorSelection } : {}),
    ...(Array.isArray(raw.excludeCredentials)
      ? {
          excludeCredentials: raw.excludeCredentials.map((cred) => ({
            type: cred.type || 'public-key',
            id: base64UrlToUint8Array(cred.id),
            ...(Array.isArray(cred.transports) ? { transports: cred.transports } : {}),
          })),
        }
      : {}),
  };
}

export function serializeWebAuthnAttestationCredential(credential: PublicKeyCredential): {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports?: string[];
  };
} {
  const response = credential.response as AuthenticatorAttestationResponse;
  const transports =
    typeof response.getTransports === 'function' ? response.getTransports() : undefined;
  return {
    id: credential.id,
    rawId: uint8ArrayToBase64Url(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: uint8ArrayToBase64Url(response.clientDataJSON),
      attestationObject: uint8ArrayToBase64Url(response.attestationObject),
      ...(Array.isArray(transports) ? { transports } : {}),
    },
  };
}

export function defaultBrowserPasskeyLabel(): string {
  if (typeof navigator === 'undefined') return 'Browser Passkey';
  const ua = navigator.userAgent || '';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /iPhone|iPad/.test(ua)
    ? 'iOS'
    : /Mac OS X|Macintosh/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : `${browser} Passkey`;
}
