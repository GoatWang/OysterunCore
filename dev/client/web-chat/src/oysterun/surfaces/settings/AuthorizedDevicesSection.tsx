import React, { useCallback, useEffect, useState } from 'react';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { OysterunOverlay } from '../../OysterunOverlay';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunHostActionErrorText } from '../../oysterunUserError';
import {
  buildWebAuthnPublicKeyCreationOptions,
  defaultBrowserPasskeyLabel,
  getWebAuthnPasskeyAvailability,
  serializeWebAuthnAttestationCredential,
} from '../../OysterunZeroTrustAuthHelpers';

export const HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID =
  'host-preferences-authorized-devices-section';

export type AuthorizedDeviceItem = {
  credential_id: string;
  type: 'native_hardware_key' | 'webauthn_passkey' | string;
  label: string;
  rp_id?: string | null;
  created_at?: string | null;
  last_used_at?: string | null;
  status: 'active' | 'revoked' | string;
  revoked_at?: string | null;
  active_session_count?: number;
  approved_browser_session_count?: number;
};

type DevicesResponse = {
  devices?: AuthorizedDeviceItem[];
};

function formatDeviceTimestamp(raw?: string | null): string {
  if (!raw) return 'Never';
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  try {
    return new Date(parsed).toLocaleString();
  } catch {
    return raw;
  }
}

export function AuthorizedDevicesSection({
  disabled,
  info,
}: {
  disabled: boolean;
  info?: React.ReactNode;
}) {
  const [devices, setDevices] = useState<AuthorizedDeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [passkeyAdding, setPasskeyAdding] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<AuthorizedDeviceItem | null>(null);

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await requestOysterunSessionSurface<DevicesResponse>('/auth/devices?include_revoked=1', {
        method: 'GET',
      });
      setDevices(Array.isArray(payload?.devices) ? payload.devices : []);
    } catch (reason) {
      setError(oysterunHostActionErrorText(reason, 'Could not load authorized devices.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const addPasskey = async () => {
    if (disabled || passkeyAdding) return;
    const availability = getWebAuthnPasskeyAvailability();
    if (!availability.supported) {
      showOysterunShellNotice(
        availability.reason ||
          'Passkey registration requires HTTPS or http://localhost in a WebAuthn-capable browser.',
        { error: true }
      );
      return;
    }
    setPasskeyAdding(true);
    try {
      const optionsPayload = await requestOysterunSessionSurface<{
        ceremony_id?: string;
        publicKey?: Parameters<typeof buildWebAuthnPublicKeyCreationOptions>[0];
      }>('/auth/passkey/register/options', {
        method: 'POST',
        body: JSON.stringify({ label: defaultBrowserPasskeyLabel() }),
      });
      if (!optionsPayload?.ceremony_id || !optionsPayload?.publicKey) {
        throw new Error('Host did not return Passkey registration options.');
      }
      const created = (await navigator.credentials.create({
        publicKey: buildWebAuthnPublicKeyCreationOptions(optionsPayload.publicKey),
      })) as PublicKeyCredential | null;
      if (!created) {
        throw new Error('Passkey creation was cancelled.');
      }
      const label = defaultBrowserPasskeyLabel();
      const serialized = serializeWebAuthnAttestationCredential(created);
      await requestOysterunSessionSurface('/auth/passkey/register/verify', {
        method: 'POST',
        body: JSON.stringify({
          ceremony_id: optionsPayload.ceremony_id,
          credential_id: serialized.rawId || serialized.id,
          client_data_json: serialized.response.clientDataJSON,
          attestation_object: serialized.response.attestationObject,
          label,
        }),
      });
      await loadDevices();
      showOysterunShellNotice(`Passkey "${label}" added for this Host.`);
    } catch (reason) {
      const msg =
        reason instanceof Error && reason.name === 'NotAllowedError'
          ? 'Passkey registration was cancelled or timed out.'
          : oysterunHostActionErrorText(reason, 'Could not add Passkey.');
      showOysterunShellNotice(msg, { error: true });
    } finally {
      setPasskeyAdding(false);
    }
  };

  const confirmRevoke = async () => {
    if (!pendingRevoke || revokingId) return;
    const target = pendingRevoke;
    setRevokingId(target.credential_id);
    setPendingRevoke(null);
    try {
      const result = await requestOysterunSessionSurface<{
        revoked_session_count?: number;
      }>(`/auth/devices/${encodeURIComponent(target.credential_id)}/revoke`, {
        method: 'POST',
        body: '{}',
      });
      await loadDevices();
      const revokedSessions = Number(result?.revoked_session_count || 0);
      showOysterunShellNotice(
        revokedSessions > 0
          ? `Revoked "${target.label}" and signed out ${revokedSessions} active session${revokedSessions === 1 ? '' : 's'}.`
          : `Revoked "${target.label}".`
      );
    } catch (reason) {
      showOysterunShellNotice(
        oysterunHostActionErrorText(reason, `Could not revoke "${target.label}".`),
        { error: true }
      );
    } finally {
      setRevokingId(null);
    }
  };

  const activeDevices = devices.filter((item) => item.status === 'active');
  const revokedDevices = devices.filter((item) => item.status !== 'active');
  const passkeyAvailability = getWebAuthnPasskeyAvailability();
  const passkeySupported = passkeyAvailability.supported;

  return (
    <section
      className="settings-section"
      id={HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID}
      data-testid="host-authorized-devices-section"
    >
      <div className="settings-section-head">
        <div>
          <h3 className="hp-title-with-info">
            <span>Authorized Devices</span>
            {info}
          </h3>
          <p className="field-hint">
            Hardware-backed phones and Passkeys allowed to sign in to this Host directly. Revoking a
            device immediately signs out that device and any browser sessions it approved.
          </p>
        </div>
      </div>
      <div className="kv-table">
        <div className="kv-label">Passkey</div>
        <div className="kv-value">
          <div className="value-stack">
            <div className="toolbar">
              <button
                type="button"
                id="host-add-passkey-btn"
                data-testid="host-add-passkey-btn"
                className="btn-primary settings-row-action-btn"
                disabled={disabled || passkeyAdding || !passkeySupported}
                onClick={() => void addPasskey()}
              >
                {passkeyAdding ? 'Adding Passkey...' : 'Add Passkey'}
              </button>
              <button
                type="button"
                id="host-devices-refresh-btn"
                className="btn-ghost btn-compact"
                disabled={loading || Boolean(revokingId)}
                onClick={() => void loadDevices()}
              >
                {loading ? 'Loading...' : 'Refresh'}
              </button>
            </div>
            {!passkeySupported ? (
              <div className="field-hint" data-testid="host-add-passkey-unavailable-hint">
                {passkeyAvailability.reason ||
                  'Open this Host over HTTPS or http://localhost in a WebAuthn-supported browser to add a Passkey.'}
              </div>
            ) : null}
          </div>
        </div>

        <div className="kv-label">Active devices</div>
        <div className="kv-value">
          <div className="value-stack" data-testid="host-authorized-devices-list">
            {error ? (
              <div className="field-hint field-warning" role="alert">
                {error}
              </div>
            ) : loading && activeDevices.length === 0 ? (
              <div className="field-hint">Loading authorized devices...</div>
            ) : activeDevices.length === 0 ? (
              <div className="field-hint" data-testid="host-authorized-devices-empty">
                No phones or Passkeys authorized yet. Generate a Pairing QR above or add a Passkey.
              </div>
            ) : (
              activeDevices.map((device) => {
                const isPhone = device.type === 'native_hardware_key';
                const approvedBrowsers = Number(device.approved_browser_session_count || 0);
                const activeSessions = Number(device.active_session_count || 0);
                return (
                  <div
                    key={device.credential_id}
                    className="detail-card compact-detail"
                    data-testid={`authorized-device-row-${device.credential_id}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '12px',
                      padding: '10px 12px',
                    }}
                  >
                    <div className="value-stack" style={{ gap: '2px', minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <strong>{device.label}</strong>
                        <span className="pill">
                          {isPhone ? 'Phone App' : 'Passkey'}
                        </span>
                      </div>
                      <div className="field-hint">
                        Added {formatDeviceTimestamp(device.created_at)} · Last used{' '}
                        {formatDeviceTimestamp(device.last_used_at)}
                        {device.rp_id ? ` · RP ${device.rp_id}` : ''}
                      </div>
                      <div className="field-hint">
                        {activeSessions} active session{activeSessions === 1 ? '' : 's'}
                        {isPhone && approvedBrowsers > 0
                          ? ` (${approvedBrowsers} phone-approved browser${approvedBrowsers === 1 ? '' : 's'})`
                          : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-danger btn-compact"
                      data-testid={`revoke-device-btn-${device.credential_id}`}
                      disabled={disabled || revokingId === device.credential_id}
                      onClick={() => setPendingRevoke(device)}
                    >
                      {revokingId === device.credential_id ? 'Revoking...' : 'Revoke'}
                    </button>
                  </div>
                );
              })
            )}

            {revokedDevices.length > 0 ? (
              <details className="detail-card compact-detail" data-testid="host-revoked-devices-details">
                <summary>Revoked devices ({revokedDevices.length})</summary>
                <div className="detail-content value-stack">
                  {revokedDevices.map((device) => (
                    <div key={device.credential_id} className="meta-text">
                      <strong>{device.label}</strong> (
                      {device.type === 'native_hardware_key' ? 'Phone App' : 'Passkey'}) — Revoked{' '}
                      {formatDeviceTimestamp(device.revoked_at)}
                    </div>
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        </div>
      </div>

      <OysterunOverlay
        open={Boolean(pendingRevoke)}
        title="Revoke device access?"
        testId="oysterun-revoke-device-overlay"
        actions={[
          {
            label: 'Cancel',
            kind: 'secondary',
            buttonProps: {
              autoFocus: true,
              'data-testid': 'oysterun-revoke-device-cancel',
            },
            onClick: () => setPendingRevoke(null),
          },
          {
            label: 'Revoke access',
            kind: 'danger',
            buttonProps: {
              'data-testid': 'oysterun-revoke-device-confirm',
            },
            onClick: () => void confirmRevoke(),
          },
        ]}
      >
        <p>
          Revoking <strong>{pendingRevoke?.label}</strong> immediately signs out this device and any
          browser sessions it approved, closing active connections right away.
        </p>
        <p>Other authorized phones and Passkeys will stay signed in.</p>
      </OysterunOverlay>
    </section>
  );
}
