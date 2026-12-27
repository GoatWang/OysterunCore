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

export function isRawIpHostname(rawHostname: string | null | undefined): boolean {
  const host = String(rawHostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host.includes(':')) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const parts = host.split('.').map((part) => Number.parseInt(part, 10));
    return parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
  }
  return false;
}

/**
 * Shared phone-reachable address check for Pairing QR (P851 UI Issue #1):
 * A separate phone cannot reach this computer's loopback or unspecified address.
 */
export function isPhoneReachablePairingUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === '0.0.0.0' || host === '::') return false;
    if (isLoopbackHostname(host)) return false;
    return true;
  } catch {
    return false;
  }
}

export function resolvePhoneReachablePairingUrl(
  candidates: Array<string | null | undefined>
): string {
  for (const candidate of candidates) {
    if (isPhoneReachablePairingUrl(candidate)) {
      return String(candidate).trim();
    }
  }
  return '';
}

export function getWebAuthnPasskeyAvailability(rawOrigin?: string | null): {
  supported: boolean;
  reason: string | null;
} {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      supported: false,
      reason: 'Open this Host over HTTPS or http://localhost in a WebAuthn-supported browser to add a Passkey.',
    };
  }
  if (
    window.isSecureContext !== true ||
    typeof window.PublicKeyCredential !== 'function' ||
    typeof navigator.credentials?.get !== 'function' ||
    typeof navigator.credentials?.create !== 'function'
  ) {
    return {
      supported: false,
      reason: 'Open this Host over HTTPS or http://localhost in a WebAuthn-supported browser to add a Passkey.',
    };
  }
  const originToCheck =
    typeof rawOrigin === 'string' && rawOrigin.trim()
      ? rawOrigin.trim()
      : typeof window.location?.origin === 'string'
        ? window.location.origin
        : '';
  if (!originToCheck) {
    return {
      supported: false,
      reason: 'Open this Host over HTTPS or http://localhost in a WebAuthn-supported browser to add a Passkey.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(originToCheck);
  } catch {
    return {
      supported: false,
      reason: 'Open this Host over HTTPS or http://localhost in a WebAuthn-supported browser to add a Passkey.',
    };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'tunnel.oysterun.com') {
    return {
      supported: false,
      reason: 'Passkeys must be registered on your Host’s own address, not the shared tunnel domain.',
    };
  }
  if (isRawIpHostname(hostname)) {
    if (isLoopbackHostname(hostname)) {
      return {
        supported: false,
        reason:
          'Passkeys cannot be used on raw IP addresses such as 127.0.0.1. Open this Host at http://localhost (or over HTTPS on a domain) to use Passkeys.',
      };
    }
    return {
      supported: false,
      reason:
        'Passkeys require HTTPS on a domain name or http://localhost — raw IP addresses are not supported.',
    };
  }
  if (parsed.protocol === 'http:' && hostname === 'localhost') {
    return { supported: true, reason: null };
  }
  if (parsed.protocol === 'https:' && hostname.length > 0) {
    return { supported: true, reason: null };
  }
  return {
    supported: false,
    reason: 'Open this Host over HTTPS or http://localhost in a WebAuthn-supported browser to add a Passkey.',
  };
}

export function isWebAuthnPasskeySupported(rawOrigin?: string | null): boolean {
  return getWebAuthnPasskeyAvailability(rawOrigin).supported;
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
