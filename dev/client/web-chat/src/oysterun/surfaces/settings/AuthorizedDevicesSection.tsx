import React, { useCallback, useEffect, useState } from 'react';
import { OysterunChevron, OysterunRefreshIcon } from '../../OysterunControls';
import { requestOysterunSessionSurface } from '../../OysterunHostClient';
import { OysterunOverlay } from '../../OysterunOverlay';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { oysterunHostActionErrorText } from '../../oysterunUserError';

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
  passkey_registration_supported?: boolean;
  passkey_rp_id?: string | null;
  permanent_origin?: string | null;
};

function formatDeviceAddedDate(raw?: string | null): string {
  if (!raw) return 'Never';
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  try {
    return new Date(parsed).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return raw;
  }
}

function formatDeviceLastUsed(raw?: string | null): string {
  if (!raw) return 'Never';
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  try {
    return new Date(parsed).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return raw;
  }
}

export function formatAuthorizedDeviceDetails(device: AuthorizedDeviceItem): string {
  const isPhone = device.type === 'native_hardware_key';
  const approvedBrowsers = Number(device.approved_browser_session_count || 0);
  const parts: string[] = [];
  if (device.type === 'webauthn_passkey') {
    parts.push('Browser');
  }
  parts.push(`Added ${formatDeviceAddedDate(device.created_at)}`);
  parts.push(`Last used ${formatDeviceLastUsed(device.last_used_at)}`);
  if (isPhone && approvedBrowsers > 0) {
    parts.push(
      approvedBrowsers === 1
        ? '1 approved browser'
        : `${approvedBrowsers} approved browsers`
    );
  }
  if (device.rp_id) {
    parts.push(`Domain ${device.rp_id}`);
  }
  return parts.join(' · ');
}

function formatAuthorizedDeviceLabel(device: AuthorizedDeviceItem): string {
  if (device.type === 'webauthn_passkey') {
    return String(device.label || 'Browser access').replace(/\bpasskey\b/gi, 'Browser access');
  }
  return String(device.label || 'Mobile App');
}

export type AuthorizedDeviceRevokeResult = {
  credential_id: string;
  push_revoke?: {
    mapped?: boolean;
    synced?: boolean;
    pending_sync?: boolean;
    installation_id?: string | null;
    code?: string;
    message?: string;
  } | null;
};

export function AuthorizedDevicesSection({
  disabled,
  info,
  onDeviceRevoked,
}: {
  disabled: boolean;
  info?: React.ReactNode;
  onDeviceRevoked?: (result: AuthorizedDeviceRevokeResult) => void;
}) {
  const [devices, setDevices] = useState<AuthorizedDeviceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<AuthorizedDeviceItem | null>(null);
  const [expandedId, setExpandedId] = useState<string>('');

  const loadDevices = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await requestOysterunSessionSurface<DevicesResponse>('/auth/devices', {
        method: 'GET',
      });
      setDevices(
        Array.isArray(payload?.devices)
          ? payload.devices.map((device) => ({
              ...device,
              label: formatAuthorizedDeviceLabel(device),
            }))
          : []
      );
    } catch (reason) {
      setError(oysterunHostActionErrorText(reason, 'Could not load authorized devices.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const confirmRevoke = async () => {
    if (!pendingRevoke || revokingId) return;
    const target = pendingRevoke;
    setRevokingId(target.credential_id);
    setPendingRevoke(null);
    try {
      const result = await requestOysterunSessionSurface<{
        revoked_session_count?: number;
        push_revoke?: AuthorizedDeviceRevokeResult['push_revoke'];
      }>(`/auth/devices/${encodeURIComponent(target.credential_id)}/revoke`, {
        method: 'POST',
        body: '{}',
      });
      await loadDevices();
      onDeviceRevoked?.({
        credential_id: target.credential_id,
        push_revoke: result?.push_revoke ?? null,
      });
      const revokedSessions = Number(result?.revoked_session_count || 0);
      if (
        result?.push_revoke?.code === 'legacy_key_unmapped_installation' ||
        result?.push_revoke?.code === 'stale_epoch_mapping'
      ) {
        showOysterunShellNotice(
          `Revoked "${target.label}". This older device key cannot be matched to push notifications automatically. Turn the phone off in Push Devices and select Save.`,
          { error: true }
        );
      } else {
        showOysterunShellNotice(
          revokedSessions > 0
            ? `Revoked "${target.label}" and signed out ${revokedSessions} active session${revokedSessions === 1 ? '' : 's'}.`
            : `Revoked "${target.label}".`
        );
      }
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

  return (
    <section
      className="table-panel"
      id={HOST_PREFERENCES_AUTHORIZED_DEVICES_SECTION_ID}
      data-testid="host-authorized-devices-section"
    >
      <div className="table-title">
        <div className="table-title-main">
          <span className="hp-title-with-info">
            <strong>Authorized Devices</strong>
            {info}
          </span>
        </div>
      </div>
      <div className="kv-table">
        <div className="kv-label settings-row-full-label">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <span>Active devices</span>
            <div
              className="toolbar"
              style={{
                flexWrap: 'nowrap',
                gap: 0,
                margin: '-12px -12px -6px 0',
                alignItems: 'center',
                justifyContent: 'flex-end',
              }}
            >
              <button
                type="button"
                className="icon-btn"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 0,
                  minWidth: 44,
                  minHeight: 44,
                  background: 'transparent',
                  border: 0,
                  boxShadow: 'none',
                  borderRadius: 0,
                  color: '#88411f',
                }}
                id="host-devices-refresh-btn"
                disabled={disabled || loading || Boolean(revokingId)}
                aria-label="Refresh"
                onClick={() => void loadDevices()}
              >
                <OysterunRefreshIcon />
              </button>
            </div>
          </div>
        </div>
        <div className="kv-value settings-row-full-value">
          <div className="value-stack" data-testid="host-authorized-devices-list">
            {error ? (
              <div role="alert" className="field-hint field-warning">
                {error}
              </div>
            ) : null}
            {loading && activeDevices.length === 0 ? (
              <span role="status">Loading authorized devices...</span>
            ) : error && activeDevices.length === 0 ? null : activeDevices.length === 0 ? (
              <div data-testid="host-authorized-devices-empty">No authorized devices</div>
            ) : (
              activeDevices.map((device) => {
                const isPhone = device.type === 'native_hardware_key';
                const isExpanded = expandedId === device.credential_id;
                const isRevokingThis = revokingId === device.credential_id;
                return (
                  <div
                    key={device.credential_id}
                    data-testid={`authorized-device-row-${device.credential_id}`}
                  >
                    <div className="toolbar" style={{ justifyContent: 'space-between' }}>
                      <button
                        type="button"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44 }}
                        className="btn-ghost btn-compact"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedId(isExpanded ? '' : device.credential_id)
                        }
                      >
                        <svg
                          width="17"
                          height="17"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          aria-hidden="true"
                        >
                          {isPhone ? (
                            <path d="M6 2h12v20H6zM10 19h4" />
                          ) : (
                            <path d="M12 12a6 6 0 1 0-3 3l7 7h4v-4h-3v-3h-2zM6 7h2" />
                          )}
                        </svg>
                        <span>{device.label}</span>
                        <OysterunChevron expanded={isExpanded} />
                      </button>
                      <button
                        type="button"
                        className={isRevokingThis ? 'btn-ghost btn-compact' : 'icon-btn'}
                        style={
                          isRevokingThis
                            ? { minHeight: 44, width: 'auto', whiteSpace: 'nowrap', flexShrink: 0, marginTop: 6 }
                            : { minHeight: 44, minWidth: 44 }
                        }
                        data-testid={`revoke-device-btn-${device.credential_id}`}
                        disabled={disabled || Boolean(revokingId)}
                        aria-label={`Revoke ${device.label}`}
                        onClick={() => setPendingRevoke(device)}
                      >
                        {isRevokingThis ? (
                          'Revoking...'
                        ) : (
                          <svg
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.7"
                            aria-hidden="true"
                          >
                            <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" />
                          </svg>
                        )}
                      </button>
                    </div>
                    {isExpanded ? (
                      <div
                        className="field-hint"
                        data-testid={`authorized-device-details-${device.credential_id}`}
                      >
                        {formatAuthorizedDeviceDetails(device)}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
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
          Revoking <strong>{pendingRevoke?.label}</strong> signs out sessions using this access
          {pendingRevoke?.type === 'native_hardware_key'
            ? ', including browsers approved by this phone'
            : ''}
          .
        </p>
        <p>Other devices keep their access.</p>
      </OysterunOverlay>
    </section>
  );
}
