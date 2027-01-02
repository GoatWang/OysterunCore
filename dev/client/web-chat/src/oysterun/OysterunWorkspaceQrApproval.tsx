// P902 (Owner 1059862 A & 1059886 A): Phone App workspace same-Host QR approval.
// Opened strictly from the sidebar ☰ menu ("Scan QR Code", first item in phone App only).
// Approves browser sign-in for the CURRENT connected Host ONLY:
// - Fetches current Host identity from same-origin GET /auth/login-options.
// - Rejects download QRs, pairing QRs, binding QRs, and other Hosts' approval QRs
//   without switching Hosts, touching foreign device keys, or consuming foreign QRs.
// - Fetches GET /auth/browser-approval/summary strictly from current verified origin
//   (NEVER trusts payload.origin from the QR) and displays summary.origin + 4-digit code.
// - Signs with OysterunDeviceKey.signPayload({ hostId: currentHostId, ... }) enforced
//   by native OysterunBridgeGate origin<->hostId binding + OS biometric/passcode unlock.
// - Cancel / Approve / Decline returns straight to the active conversation without logging out.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { OysterunOverlay } from './OysterunOverlay';
import { showOysterunShellNotice } from './OysterunShellNotice';
import './OysterunWorkspaceQrApproval.css';

export function decodeWorkspaceQrImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number
): string {
  if (!width || !height || !data?.length) return '';
  const bundledResult = jsQR(data, width, height, { inversionAttempts: 'attemptBoth' });
  if (bundledResult?.data) return bundledResult.data;
  const globalJsQr = (
    window as unknown as {
      jsQR?: (d: Uint8ClampedArray, w: number, h: number, opts?: unknown) => { data?: string } | null;
    }
  ).jsQR;
  if (typeof globalJsQr === 'function') {
    return globalJsQr(data, width, height, { inversionAttempts: 'attemptBoth' })?.data || '';
  }
  return '';
}

type OysterunDeviceKeyBridge = {
  hasHostKey: (options: { hostId: string }) => Promise<{
    exists?: boolean;
    hardwareBacked?: boolean;
    publicKeyPem?: string;
    credentialId?: string | null;
  }>;
  signPayload: (options: {
    hostId: string;
    payloadBase64: string;
    promptTitle?: string;
    requireBiometric?: boolean;
  }) => Promise<{
    signatureBase64Url?: string;
    hardwareBacked?: boolean;
  }>;
};

type BrowserApprovalQrPayload = {
  hostId: string;
  transactionId: string;
  verificationCode: string;
};

type ActiveApprovalSummary = {
  hostId: string;
  hostDisplayName: string;
  hostFingerprint: string;
  transactionId: string;
  verificationCode: string;
  browserOrigin: string;
  browserLabel: string;
  nonce: string;
  expiresAtMs: number;
  credentialId: string;
};

const DOWNLOAD_QR_NOTICE =
  'This is the Oysterun App download QR code, not a browser approval code.';
const SAME_HOST_ONLY_NOTICE =
  'From this workspace, Scan QR Code can only approve browser sign-in for this Host. Log out to the Host list to pair or switch Hosts.';
const FOREIGN_HOST_APPROVAL_NOTICE =
  'This approval code is for another Host. Stay here and enter that Host’s password in your browser, or log out to the Host list to approve another Host.';
const NO_DEVICE_KEY_NOTICE =
  'This phone does not have an active device key for this Host and cannot approve browser sign-in.';

function getDeviceKeyBridge(): OysterunDeviceKeyBridge | null {
  const cap = (window as unknown as {
    Capacitor?: {
      Plugins?: { OysterunDeviceKey?: Partial<OysterunDeviceKeyBridge> };
      isPluginAvailable?: (name: string) => boolean;
      nativePromise?: (
        pluginName: string,
        methodName: string,
        options: Record<string, unknown>
      ) => Promise<unknown>;
    };
  }).Capacitor;
  if (!cap) return null;
  const plugin = cap.Plugins?.OysterunDeviceKey;
  const nativeFallback: OysterunDeviceKeyBridge | null =
    typeof cap.isPluginAvailable === 'function' &&
    cap.isPluginAvailable('OysterunDeviceKey') &&
    typeof cap.nativePromise === 'function'
      ? {
          hasHostKey: (options) =>
            cap.nativePromise?.('OysterunDeviceKey', 'hasHostKey', options) as Promise<{
              exists: boolean;
              hardwareBacked?: boolean;
              publicKeyPem?: string;
            }>,
          signPayload: (options) =>
            cap.nativePromise?.('OysterunDeviceKey', 'signPayload', options) as Promise<{
              signatureBase64Url: string;
              publicKeyPem: string;
              hardwareBacked?: boolean;
            }>,
        }
      : null;
  if (
    plugin &&
    typeof plugin.hasHostKey === 'function' &&
    typeof plugin.signPayload === 'function'
  ) {
    return plugin as OysterunDeviceKeyBridge;
  }
  if (plugin && nativeFallback) {
    return {
      ...nativeFallback,
      ...plugin,
    } as OysterunDeviceKeyBridge;
  }
  return nativeFallback;
}

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return window.btoa(binary);
}

function pemToNormalizedBody(pem: string | null | undefined): string {
  return String(pem || '')
    .replace(/-----[^-]+-----/g, '')
    .replace(/\s+/g, '');
}

function canonicalizeExtra(extra: Record<string, unknown> | undefined): string {
  if (!extra || typeof extra !== 'object') return '{}';
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(extra).sort()) {
    const val = extra[key];
    if (val === undefined) continue;
    ordered[key] = val;
  }
  return JSON.stringify(ordered);
}

export function buildWorkspaceBrowserApprovalCanonicalPayload(fields: {
  host_id: string;
  host_fingerprint: string;
  credential_id: string;
  transaction_id: string;
  nonce: string;
  expires_at_ms: number;
  decision: 'approve' | 'decline';
  verification_code: string;
}): string {
  return [
    'oysterun.p851.auth.v1',
    'operation=browser-approval',
    `host_id=${String(fields.host_id || '').trim()}`,
    `host_fingerprint=${String(fields.host_fingerprint || '').trim()}`,
    `credential_id=${String(fields.credential_id || '').trim()}`,
    `transaction_id=${String(fields.transaction_id || '').trim()}`,
    `nonce=${String(fields.nonce || '').trim()}`,
    `expires_at_ms=${Number(fields.expires_at_ms) || 0}`,
    `extra=${canonicalizeExtra({
      decision: fields.decision,
      verification_code: fields.verification_code,
    })}`,
  ].join('\n');
}

function isOysterunDownloadQrUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      (host === 'oysterun.com' || host === 'www.oysterun.com') &&
      (parsed.pathname === '/download' || parsed.pathname === '/download/')
    );
  } catch {
    return false;
  }
}

export function parseWorkspaceApprovalQrPayload(rawValue: string):
  | { ok: true; payload: BrowserApprovalQrPayload }
  | { ok: false; reason: 'download' | 'not_approval' | 'invalid'; message: string } {
  const raw = String(rawValue || '').trim();
  if (!raw) {
    return { ok: false, reason: 'invalid', message: 'QR code could not be read.' };
  }
  if (isOysterunDownloadQrUrl(raw)) {
    return { ok: false, reason: 'download', message: DOWNLOAD_QR_NOTICE };
  }
  let parsed: Record<string, unknown>;
  try {
    const decoded = JSON.parse(raw) as unknown;
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
      return { ok: false, reason: 'not_approval', message: SAME_HOST_ONLY_NOTICE };
    }
    parsed = decoded as Record<string, unknown>;
  } catch {
    return { ok: false, reason: 'not_approval', message: SAME_HOST_ONLY_NOTICE };
  }
  const candidate =
    parsed.qr_payload && typeof parsed.qr_payload === 'object' && !Array.isArray(parsed.qr_payload)
      ? (parsed.qr_payload as Record<string, unknown>)
      : parsed;

  if (candidate.type !== 'oysterun_browser_approval' || Number(candidate.version) !== 2) {
    return { ok: false, reason: 'not_approval', message: SAME_HOST_ONLY_NOTICE };
  }
  const hostId = String(candidate.host_id || candidate.h || '').trim();
  const transactionId = String(candidate.transaction_id || candidate.approval_id || '').trim();
  const verificationCode = String(candidate.verification_code || '').trim();
  if (!hostId || !transactionId) {
    return {
      ok: false,
      reason: 'invalid',
      message: 'Browser approval QR code is missing required fields.',
    };
  }
  return {
    ok: true,
    payload: {
      hostId,
      transactionId,
      verificationCode,
    },
  };
}

function authHeaders(): HeadersInit {
  try {
    const token = window.localStorage.getItem('oysterun_token')?.trim() ?? '';
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

async function resolveCurrentHostCredentialId(
  hostId: string,
  hasKeyResult: { credentialId?: string | null; publicKeyPem?: string }
): Promise<string | null> {
  const directId =
    typeof hasKeyResult.credentialId === 'string' && hasKeyResult.credentialId.trim()
      ? hasKeyResult.credentialId.trim()
      : '';
  if (directId) return directId;

  const expectedBody = pemToNormalizedBody(hasKeyResult.publicKeyPem);
  if (!expectedBody) return null;

  try {
    const res = await fetch('/auth/devices', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...authHeaders(),
      },
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      devices?: Array<{
        credential_id?: string;
        type?: string;
        revoked?: boolean;
        status?: string;
        public_key_spki_b64?: string;
        public_key_pem?: string;
        host_id?: string;
      }>;
    };
    const devices = Array.isArray(data.devices) ? data.devices : [];
    for (const dev of devices) {
      if (dev.revoked === true || dev.status === 'revoked') continue;
      if (dev.host_id && dev.host_id !== hostId) continue;
      const body =
        typeof dev.public_key_spki_b64 === 'string' && dev.public_key_spki_b64.trim()
          ? dev.public_key_spki_b64.replace(/\s+/g, '')
          : pemToNormalizedBody(dev.public_key_pem);
      if (body && body === expectedBody && typeof dev.credential_id === 'string' && dev.credential_id.trim()) {
        return dev.credential_id.trim();
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function validateAndLoadWorkspaceApprovalSummary(
  rawQrValue: string
): Promise<{ ok: true; summary: ActiveApprovalSummary } | { ok: false; message: string }> {
  const parsed = parseWorkspaceApprovalQrPayload(rawQrValue);
  if (!parsed.ok) {
    return { ok: false, message: parsed.message };
  }
  const { payload } = parsed;

  // 1. Confirm current connected Host identity strictly from same-origin /auth/login-options.
  let currentHostId = '';
  let currentHostName = '';
  try {
    const optRes = await fetch('/auth/login-options', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const optData = (await optRes.json().catch(() => ({}))) as {
      host_id?: string;
      host_display_name?: string;
    };
    if (!optRes.ok || !optData.host_id) {
      return { ok: false, message: 'Could not verify the current Host identity.' };
    }
    currentHostId = String(optData.host_id).trim();
    currentHostName = String(optData.host_display_name || '').trim();
  } catch {
    return { ok: false, message: 'Could not reach this Host to verify the approval code.' };
  }

  // 2. Enforce strict same-Host-only rule BEFORE any Host summary fetch or device-key call.
  if (payload.hostId !== currentHostId) {
    return { ok: false, message: FOREIGN_HOST_APPROVAL_NOTICE };
  }

  // 3. Require an active hardware device key for THIS Host on this phone.
  const deviceKey = getDeviceKeyBridge();
  if (!deviceKey) {
    return { ok: false, message: NO_DEVICE_KEY_NOTICE };
  }
  let hasKey: {
    exists?: boolean;
    hardwareBacked?: boolean;
    publicKeyPem?: string;
    credentialId?: string | null;
  };
  try {
    hasKey = await deviceKey.hasHostKey({ hostId: currentHostId });
  } catch {
    return { ok: false, message: NO_DEVICE_KEY_NOTICE };
  }
  if (!hasKey?.exists || !hasKey?.hardwareBacked) {
    return { ok: false, message: NO_DEVICE_KEY_NOTICE };
  }
  const credentialId = await resolveCurrentHostCredentialId(currentHostId, hasKey);
  if (!credentialId) {
    return { ok: false, message: NO_DEVICE_KEY_NOTICE };
  }

  // 4. Fetch approval summary strictly from current verified origin (NEVER payload.origin from QR).
  let summaryData: {
    transaction_id?: string;
    host_id?: string;
    host_display_name?: string;
    host_fingerprint?: string;
    origin?: string;
    browser_label?: string;
    verification_code?: string;
    nonce?: string;
    expires_at_ms?: number;
    error?: string;
  };
  try {
    const summaryRes = await fetch(
      `/auth/browser-approval/summary?transaction_id=${encodeURIComponent(payload.transactionId)}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      }
    );
    summaryData = (await summaryRes.json().catch(() => ({}))) as typeof summaryData;
    if (!summaryRes.ok || !summaryData?.transaction_id || !summaryData?.nonce) {
      return {
        ok: false,
        message: summaryData?.error || 'Browser approval request expired or is invalid.',
      };
    }
  } catch {
    return { ok: false, message: 'Could not load the browser sign-in request from this Host.' };
  }

  const summaryHostId = String(summaryData.host_id || '').trim();
  if (summaryHostId && summaryHostId !== currentHostId) {
    return { ok: false, message: FOREIGN_HOST_APPROVAL_NOTICE };
  }
  const verifiedOrigin = String(summaryData.origin || '').trim();
  const verifiedCode = String(summaryData.verification_code || '').trim();
  if (!verifiedOrigin || !verifiedCode) {
    return {
      ok: false,
      message: 'This Host did not return a verified origin and 4-digit code for this request.',
    };
  }

  return {
    ok: true,
    summary: {
      hostId: currentHostId,
      hostDisplayName: String(summaryData.host_display_name || currentHostName || currentHostId).trim(),
      hostFingerprint: String(summaryData.host_fingerprint || '').trim(),
      transactionId: String(summaryData.transaction_id).trim(),
      verificationCode: verifiedCode,
      browserOrigin: verifiedOrigin,
      browserLabel: String(summaryData.browser_label || 'Web browser').trim(),
      nonce: String(summaryData.nonce).trim(),
      expiresAtMs: Number(summaryData.expires_at_ms) || 0,
      credentialId,
    },
  };
}

export function OysterunWorkspaceQrApproval({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const activeScanRef = useRef(false);

  const [scanMessage, setScanMessage] = useState('');
  const [summary, setSummary] = useState<ActiveApprovalSummary | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState('');

  const stopCamera = useCallback(() => {
    activeScanRef.current = false;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleCloseAll = useCallback(() => {
    stopCamera();
    setSummary(null);
    setApprovalError('');
    setApprovalBusy(false);
    setScanMessage('');
    onClose();
  }, [onClose, stopCamera]);

  const handleDecodedQr = useCallback(
    async (rawValue: string) => {
      stopCamera();
      const result = await validateAndLoadWorkspaceApprovalSummary(rawValue);
      if (!result.ok) {
        showOysterunShellNotice(result.message, { error: true });
        handleCloseAll();
        return;
      }
      setApprovalError('');
      setSummary(result.summary);
    },
    [handleCloseAll, stopCamera]
  );

  useEffect(() => {
    if (!open || summary) {
      stopCamera();
      return undefined;
    }
    let cancelled = false;
    activeScanRef.current = true;
    setScanMessage('');

    const BarcodeDetectorCtor = (
      window as unknown as {
        BarcodeDetector?: new (opts: { formats: string[] }) => {
          detect: (src: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
        };
      }
    ).BarcodeDetector;
    const detector = BarcodeDetectorCtor
      ? (() => {
          try {
            return new BarcodeDetectorCtor({ formats: ['qr_code'] });
          } catch {
            return null;
          }
        })()
      : null;

    const decodeSource = async (source: HTMLVideoElement | HTMLImageElement): Promise<string> => {
      if (detector) {
        try {
          const found = await detector.detect(source);
          const first = found?.[0]?.rawValue;
          if (first) return first;
        } catch {
          // Fall back to jsQR if present.
        }
      }
      const canvas = canvasRef.current;
      if (!canvas) return '';
      const width = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
      const height = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
      if (!width || !height) return '';
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return '';
      ctx.drawImage(source, 0, 0, width, height);
      const imageData = ctx.getImageData(0, 0, width, height);
      return decodeWorkspaceQrImageData(imageData.data, width, height);
    };

    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setScanMessage('Camera unavailable. Choose a photo to scan.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled || !activeScanRef.current) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        const tick = async () => {
          if (cancelled || !activeScanRef.current || !videoRef.current) return;
          try {
            const value = await decodeSource(videoRef.current);
            if (value && !cancelled && activeScanRef.current) {
              await handleDecodedQr(value);
              return;
            }
          } catch {
            // Frame not ready yet.
          }
          if (!cancelled && activeScanRef.current) {
            rafRef.current = window.requestAnimationFrame(() => void tick());
          }
        };
        rafRef.current = window.requestAnimationFrame(() => void tick());
      } catch {
        if (!cancelled) {
          setScanMessage('Camera unavailable. Choose a photo to scan.');
        }
      }
    })();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [handleDecodedQr, open, stopCamera, summary]);

  const onPhotoChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const BarcodeDetectorCtor = (
        window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => {
            detect: (src: CanvasImageSource) => Promise<Array<{ rawValue?: string }>>;
          };
        }
      ).BarcodeDetector;
      let decoded = '';
      if (BarcodeDetectorCtor) {
        try {
          const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
          const results = await detector.detect(img);
          decoded = results?.[0]?.rawValue || '';
        } catch {
          decoded = '';
        }
      }
      if (!decoded) {
        const canvas = canvasRef.current;
        if (canvas && img.naturalWidth && img.naturalHeight) {
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight);
            const imageData = ctx.getImageData(0, 0, img.naturalWidth, img.naturalHeight);
            decoded = decodeWorkspaceQrImageData(
              imageData.data,
              img.naturalWidth,
              img.naturalHeight
            );
          }
        }
      }
      if (decoded) {
        await handleDecodedQr(decoded);
      } else {
        setScanMessage('No readable QR code in this photo. Try another.');
      }
    } catch {
      setScanMessage('Could not read this photo. Try another.');
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const decideApproval = async (decision: 'approve' | 'decline') => {
    if (!summary || approvalBusy) return;
    const deviceKey = getDeviceKeyBridge();
    if (!deviceKey) {
      setApprovalError(NO_DEVICE_KEY_NOTICE);
      return;
    }
    setApprovalBusy(true);
    setApprovalError('');
    try {
      const canonical = buildWorkspaceBrowserApprovalCanonicalPayload({
        host_id: summary.hostId,
        host_fingerprint: summary.hostFingerprint,
        credential_id: summary.credentialId,
        transaction_id: summary.transactionId,
        nonce: summary.nonce,
        expires_at_ms: summary.expiresAtMs,
        decision,
        verification_code: summary.verificationCode,
      });
      const signRes = await deviceKey.signPayload({
        hostId: summary.hostId,
        payloadBase64: utf8ToBase64(canonical),
        promptTitle:
          decision === 'approve' ? 'Approve browser sign-in' : 'Decline browser sign-in',
        requireBiometric: true,
      });
      if (!signRes?.hardwareBacked || !signRes?.signatureBase64Url) {
        throw new Error('Hardware key signing was rejected.');
      }
      const res = await fetch('/auth/browser-approval/decide', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          transaction_id: summary.transactionId,
          decision,
          credential_id: summary.credentialId,
          host_id: summary.hostId,
          host_fingerprint: summary.hostFingerprint,
          verification_code: summary.verificationCode,
          signature_b64: signRes.signatureBase64Url,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Browser approval failed (HTTP ${res.status}).`);
      }
      showOysterunShellNotice(
        decision === 'approve' ? 'Browser sign-in approved.' : 'Browser sign-in request declined.'
      );
      handleCloseAll();
    } catch (err) {
      setApprovalError(
        err instanceof Error ? err.message : 'Could not complete browser approval.'
      );
      setApprovalBusy(false);
    }
  };

  if (!open) return null;

  if (summary) {
    return (
      <OysterunOverlay
        open
        title="Approve browser sign-in?"
        testId="oysterun-workspace-browser-approval-overlay"
        backdropClassName="oysterun-workspace-approval-backdrop"
        actions={[
          {
            label: approvalBusy ? 'Approving…' : 'Approve Sign-In',
            kind: 'primary',
            buttonProps: {
              disabled: approvalBusy,
              'data-testid': 'oysterun-workspace-approval-approve-btn',
            },
            onClick: () => void decideApproval('approve'),
          },
          {
            label: 'Decline',
            kind: 'secondary',
            buttonProps: {
              disabled: approvalBusy,
              'data-testid': 'oysterun-workspace-approval-decline-btn',
            },
            onClick: () => void decideApproval('decline'),
          },
          {
            label: 'Cancel',
            kind: 'secondary',
            buttonProps: {
              disabled: approvalBusy,
              'data-testid': 'oysterun-workspace-approval-cancel-btn',
            },
            onClick: handleCloseAll,
          },
        ]}
      >
        <p>
          Verify the Host, browser address, and 4-digit code below match the browser screen before
          approving.
        </p>
        <div
          style={{
            padding: '12px 14px',
            borderRadius: '10px',
            background: 'rgba(0,0,0,0.04)',
            display: 'grid',
            gap: '4px',
          }}
        >
          <strong data-testid="oysterun-workspace-approval-host-name">
            {summary.hostDisplayName}
          </strong>
          <span
            data-testid="oysterun-workspace-approval-origin"
            style={{ fontSize: '13px', wordBreak: 'break-all' }}
          >
            {summary.browserOrigin}
          </span>
          <span
            data-testid="oysterun-workspace-approval-browser"
            style={{ fontSize: '13px', opacity: 0.8 }}
          >
            {summary.browserLabel}
          </span>
          <code
            data-testid="oysterun-workspace-approval-code"
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: '28px',
              letterSpacing: '0.24em',
              marginTop: '6px',
            }}
          >
            {summary.verificationCode}
          </code>
        </div>
        {approvalError ? (
          <p role="alert" style={{ color: '#b42318', marginTop: '8px' }}>
            {approvalError}
          </p>
        ) : null}
      </OysterunOverlay>
    );
  }

  return (
    <div
      data-testid="oysterun-workspace-qr-scanner"
      role="dialog"
      aria-modal="true"
      aria-label="Scan QR Code"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1400,
        background: '#000',
        color: '#fff',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: 'max(16px, env(safe-area-inset-top)) 16px max(24px, env(safe-area-inset-bottom))',
      }}
    >
      <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <button
          type="button"
          data-testid="oysterun-workspace-qr-cancel-btn"
          onClick={handleCloseAll}
          style={{
            background: 'rgba(255,255,255,0.16)',
            color: '#fff',
            border: 0,
            borderRadius: '999px',
            padding: '10px 16px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          ← Cancel
        </button>
        <span style={{ fontWeight: 600 }}>Scan QR Code</span>
        <span style={{ width: '72px' }} />
      </div>
      <video
        ref={videoRef}
        playsInline
        muted
        style={{
          width: '100%',
          maxHeight: '65vh',
          objectFit: 'cover',
          borderRadius: '14px',
        }}
      />
      <canvas ref={canvasRef} hidden />
      <div style={{ display: 'grid', gap: '10px', width: '100%', maxWidth: '340px', textAlign: 'center' }}>
        <p style={{ margin: 0, fontSize: '14px', opacity: 0.9 }}>
          {scanMessage || 'Point at the browser approval QR code for this Host.'}
        </p>
        <button
          type="button"
          onClick={() => photoInputRef.current?.click()}
          style={{
            background: '#fff',
            color: '#1b1b1b',
            border: 0,
            borderRadius: '12px',
            padding: '12px 16px',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Choose from photos
        </button>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(event) => void onPhotoChange(event)}
        />
      </div>
    </div>
  );
}
