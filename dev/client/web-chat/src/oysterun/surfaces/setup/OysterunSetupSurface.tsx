import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { OYSTERUN_HOST_AUTH_CHANGED_EVENT } from '../../OysterunHostAuthBoundary';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import OysterunAvatarUrl from '../../../../public/res/oysterun/avatars/oysterun.png';
import './OysterunSetupSurface.css';

export type SetupStep = 'step1' | 'step2' | 'step2a' | 'step2b';

export type HostSetupStatusPayload = {
  initialized: boolean;
  setup_required: boolean;
  local_only: boolean;
  remote_state: string;
  remote_ready: boolean;
  local_origin: string;
  remote_url?: string | null;
  download_url?: string;
  download_qr_svg_data_uri?: string;
  init_token_valid: boolean;
  default_display_name?: string;
  default_browse_root?: string;
  default_telemetry_enabled?: boolean;
};

type BrowseFoldersPayload = {
  current_path: string;
  parent_path: string | null;
  directories: Array<{ name: string; path: string }>;
};

const DOWNLOAD_URL = 'https://oysterun.com/download';

export function OysterunSetupSurface({
  onSetupCompleted,
}: {
  onSetupCompleted?: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const initialInitToken = useMemo(() => searchParams.get('init_token')?.trim() || '', [searchParams]);
  const requestedStep = useMemo(() => searchParams.get('step')?.trim() || '', [searchParams]);

  const [initToken] = useState(initialInitToken);
  const [status, setStatus] = useState<HostSetupStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [step, setStep] = useState<SetupStep>(() => (requestedStep === 'phone' ? 'step2a' : 'step1'));

  const [displayName, setDisplayName] = useState('');
  const [browseRoot, setBrowseRoot] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // P848 Override 2: Help improve Oysterun? defaults to ON (true) in Desktop /app/setup.
  const [telemetryEnabled, setTelemetryEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Folder picker state for Step 1 desktop browser convenience.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerData, setPickerData] = useState<BrowseFoldersPayload | null>(null);
  const [pickerError, setPickerError] = useState('');

  // Step 2B login QR (only generated when user explicitly enters Step 2B on a Remote Ready Host).
  const [step2bQr, setStep2bQr] = useState<{ qr_svg_data_uri?: string; expires_at?: string } | null>(null);
  const [step2bLoading, setStep2bLoading] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const qs = initToken ? `?init_token=${encodeURIComponent(initToken)}` : '';
      const response = await fetch(`/setup/status${qs}`, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) {
        throw new Error(`Unable to check setup status (${response.status})`);
      }
      const payload = (await response.json()) as HostSetupStatusPayload;
      setStatus(payload);
      if (payload.default_display_name && !displayName) {
        setDisplayName(payload.default_display_name);
      }
      if (payload.default_browse_root && !browseRoot) {
        setBrowseRoot(payload.default_browse_root);
      }
      if (typeof payload.default_telemetry_enabled === 'boolean') {
        setTelemetryEnabled(payload.default_telemetry_enabled);
      }
      if (payload.initialized) {
        setStep(requestedStep === 'phone' ? 'step2a' : 'step2');
      } else {
        setStep('step1');
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach Oysterun Host.');
    } finally {
      setLoading(false);
    }
  }, [initToken, requestedStep]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const browseDirectory = useCallback(
    async (targetPath?: string) => {
      setPickerLoading(true);
      setPickerError('');
      try {
        const response = await fetch('/setup/browse-folders', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            init_token: initToken || undefined,
            path: targetPath || browseRoot || undefined,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload?.error || 'Could not browse folders.');
        }
        setPickerData(payload as BrowseFoldersPayload);
      } catch (err) {
        setPickerError(err instanceof Error ? err.message : 'Could not browse folders.');
      } finally {
        setPickerLoading(false);
      }
    },
    [browseRoot, initToken]
  );

  const handleStep1Submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError('');
    if (!displayName.trim()) {
      setFormError('Please enter a Host name.');
      return;
    }
    if (!browseRoot.trim()) {
      setFormError('Please enter a Default project browse root.');
      return;
    }
    if (!password.trim()) {
      setFormError('Please set a Host password.');
      return;
    }
    if (password !== confirmPassword) {
      setFormError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/setup/complete', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          init_token: initToken,
          display_name: displayName.trim(),
          default_browse_root: browseRoot.trim(),
          password,
          daily_telemetry_enabled: telemetryEnabled,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error || `Setup failed (${response.status})`);
      }

      // Immediately scrub the one-time init token from browser history URL.
      try {
        window.history.replaceState(null, '', '/app/setup');
      } catch {
        // Ignore history restrictions in synthetic test environments.
      }
      setPassword('');
      setConfirmPassword('');
      setStatus((prev) =>
        prev
          ? { ...prev, initialized: true, setup_required: false, init_token_valid: false }
          : prev
      );
      window.dispatchEvent(new Event(OYSTERUN_HOST_AUTH_CHANGED_EVENT));
      onSetupCompleted?.();
      setStep('step2');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save setup.');
    } finally {
      setSubmitting(false);
    }
  };

  // Step 2B ONLY: optionally fetch existing login QR if already Remote Ready.
  // NEVER invoked on Step 2 localhost path or Step 2A (Back / Skip).
  const enterStep2B = async () => {
    setStep('step2b');
    if (!status?.remote_ready) return;
    setStep2bLoading(true);
    try {
      const response = await fetch('/auth/bootstrap-token', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
      });
      if (response.ok) {
        const data = await response.json();
        setStep2bQr(data);
      }
    } catch {
      // Non-fatal: fallback UI guides user to Host Preferences.
    } finally {
      setStep2bLoading(false);
    }
  };

  const openSessionsLocal = () => {
    navigate('/app/sessions', { replace: true });
  };

  const stepBadgeLabel =
    step === 'step1'
      ? 'FIRST-RUN SETUP · STEP 1 OF 2'
      : step === 'step2'
        ? 'HOST READY · STEP 2 OF 2'
        : step === 'step2a'
          ? 'PHONE PAIRING · STEP 2A'
          : 'PHONE PAIRING · STEP 2B';

  return (
    <div className="oysterun-setup-page" data-oysterun-setup-page={step}>
      <header className="oysterun-setup-header">
        <div className="oysterun-setup-brand">
          <img src={OysterunAvatarUrl} alt="Oysterun Host" />
          <span className="oysterun-setup-brand-title">Oysterun Host</span>
        </div>
        <span className="oysterun-setup-step-badge" id="oysterun-setup-step-badge">
          {stepBadgeLabel}
        </span>
      </header>

      <main className="oysterun-setup-card">
        {loading ? (
          <p className="oysterun-setup-lead">Checking Oysterun Host setup…</p>
        ) : loadError ? (
          <>
            <h1>Unable to load setup</h1>
            <div className="oysterun-setup-error" role="alert">
              {loadError}
            </div>
            <div className="oysterun-setup-actions">
              <button
                type="button"
                className="oysterun-setup-btn-primary"
                onClick={() => void loadStatus()}
              >
                Retry
              </button>
            </div>
          </>
        ) : step === 'step1' ? (
          status && !status.init_token_valid ? (
            <div data-oysterun-setup-init-token="invalid">
              <h1>Local setup token required</h1>
              <p className="oysterun-setup-lead">
                First-run setup can only be opened using the one-time localhost link created by the
                Oysterun Host launcher on this computer.
              </p>
              <div className="oysterun-setup-error" role="alert">
                Open <strong>Oysterun Host</strong> from Applications or the menu bar (or run{' '}
                <code>oysterun setup</code> in your terminal) to begin first-run setup.
              </div>
            </div>
          ) : (
            <form onSubmit={(event) => void handleStep1Submit(event)} data-oysterun-setup-form="step1">
              <h1>Set up Oysterun Host</h1>
              <p className="oysterun-setup-lead">
                Works locally on this computer right away — no Oysterun account or remote tunnel
                needed.
              </p>

              {formError ? (
                <div className="oysterun-setup-error" role="alert" id="oysterun-setup-error">
                  {formError}
                </div>
              ) : null}

              <div className="oysterun-setup-field">
                <label htmlFor="setup-display-name">1. Host name</label>
                <input
                  id="setup-display-name"
                  type="text"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="My Mac"
                  autoComplete="off"
                  required
                />
              </div>

              <div className="oysterun-setup-field">
                <label htmlFor="setup-browse-root">2. Default project browse root</label>
                <div className="oysterun-setup-input-row">
                  <input
                    id="setup-browse-root"
                    type="text"
                    value={browseRoot}
                    onChange={(event) => setBrowseRoot(event.target.value)}
                    placeholder="~/OysterunAgents"
                    autoComplete="off"
                    required
                  />
                  <button
                    type="button"
                    className="oysterun-setup-btn-secondary"
                    id="setup-browse-picker-btn"
                    onClick={() => {
                      const next = !pickerOpen;
                      setPickerOpen(next);
                      if (next) void browseDirectory(browseRoot);
                    }}
                  >
                    {pickerOpen ? 'Hide' : 'Browse…'}
                  </button>
                </div>
                <div className="oysterun-setup-hint">
                  Folder where Oysterun browses your projects (created automatically if needed).
                </div>
                {pickerOpen ? (
                  <div className="oysterun-setup-folder-picker" id="setup-folder-picker">
                    {pickerError ? (
                      <div className="oysterun-setup-error">{pickerError}</div>
                    ) : pickerLoading ? (
                      <div className="oysterun-setup-hint">Loading folders…</div>
                    ) : pickerData ? (
                      <>
                        <div className="oysterun-setup-input-row">
                          <span className="oysterun-setup-hint" style={{ flex: 1 }}>
                            {pickerData.current_path}
                          </span>
                          {pickerData.parent_path ? (
                            <button
                              type="button"
                              className="oysterun-setup-btn-secondary"
                              onClick={() => void browseDirectory(pickerData.parent_path!)}
                            >
                              Up
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="oysterun-setup-btn-primary"
                            onClick={() => {
                              setBrowseRoot(pickerData.current_path);
                              setPickerOpen(false);
                            }}
                          >
                            Use folder
                          </button>
                        </div>
                        <ul className="oysterun-setup-folder-list">
                          {pickerData.directories.map((dir) => (
                            <li key={dir.path}>
                              <button
                                type="button"
                                onClick={() => void browseDirectory(dir.path)}
                              >
                                {dir.name}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="oysterun-setup-field">
                <label htmlFor="setup-password">3. Host password</label>
                <input
                  id="setup-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Create a local Host password"
                  autoComplete="new-password"
                  required
                />
              </div>

              <div className="oysterun-setup-field">
                <label htmlFor="setup-password-confirm">Confirm Host password</label>
                <input
                  id="setup-password-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter Host password"
                  autoComplete="new-password"
                  required
                />
                <div className="oysterun-setup-hint">
                  Protects this Host on localhost and LAN. This browser stays signed in across
                  restarts for 30 days of activity.
                </div>
              </div>

              <div className="oysterun-setup-toggle-card">
                <div>
                  <div className="oysterun-setup-toggle-title">4. Help improve Oysterun?</div>
                  <div className="oysterun-setup-toggle-desc">
                    Send an anonymous daily summary directly to Oysterun Cloud. Never sends chats,
                    files, or paths. You can turn this off now or anytime in Host Preferences.
                  </div>
                </div>
                <button
                  id="setup-telemetry-toggle"
                  type="button"
                  role="switch"
                  aria-label="Help improve Oysterun?"
                  aria-checked={telemetryEnabled ? 'true' : 'false'}
                  className="oysterun-setup-switch"
                  onClick={() => setTelemetryEnabled((current) => !current)}
                />
              </div>

              <div className="oysterun-setup-actions">
                <button
                  id="setup-save-start-btn"
                  type="submit"
                  className="oysterun-setup-btn-primary"
                  disabled={submitting}
                >
                  {submitting ? 'Saving…' : 'Save & Start Oysterun'}
                </button>
              </div>
            </form>
          )
        ) : step === 'step2' ? (
          <div data-oysterun-setup-step="choose">
            <h1>Where do you want to use Oysterun?</h1>
            <p className="oysterun-setup-lead">
              Your local Host is running and signed in on this browser. Choose how you want to start.
            </p>
            <div className="oysterun-setup-choice-grid">
              <button
                id="setup-choose-localhost-btn"
                type="button"
                className="oysterun-setup-choice-btn"
                onClick={openSessionsLocal}
              >
                <strong>Use on this computer (localhost)</strong>
                <span>
                  Open Oysterun right away in Local only mode. No account, no remote tunnel, and no
                  QR code required.
                </span>
              </button>
              <button
                id="setup-choose-phone-btn"
                type="button"
                className="oysterun-setup-choice-btn"
                onClick={() => setStep('step2a')}
              >
                <strong>Use on Phone App (Remote Access)</strong>
                <span>
                  Download the Oysterun mobile app and pair this computer for remote access from
                  anywhere.
                </span>
              </button>
            </div>
          </div>
        ) : step === 'step2a' ? (
          <div data-oysterun-setup-step="phone-download">
            <h1>Download Oysterun App</h1>
            <p className="oysterun-setup-lead">
              Scan this smart QR code with your phone camera to install Oysterun for iOS or Android,
              or continue if you already have the app.
            </p>
            <div className="oysterun-setup-qr-box" data-oysterun-setup-download-qr="true">
              {status?.download_qr_svg_data_uri ? (
                <img
                  id="setup-download-qr-image"
                  src={status.download_qr_svg_data_uri}
                  alt="QR code to download Oysterun App at oysterun.com/download"
                />
              ) : null}
              <a
                href={status?.download_url || DOWNLOAD_URL}
                target="_blank"
                rel="noreferrer"
                style={{ color: '#8e451f', fontWeight: 700, fontSize: '13.5px' }}
              >
                {status?.download_url || DOWNLOAD_URL}
              </a>
            </div>
            <div className="oysterun-setup-actions" style={{ justifyContent: 'space-between' }}>
              <button
                id="setup-phone-back-btn"
                type="button"
                className="oysterun-setup-btn-secondary"
                onClick={() => setStep('step2')}
              >
                ← Back
              </button>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button
                  id="setup-phone-skip-btn"
                  type="button"
                  className="oysterun-setup-btn-secondary"
                  onClick={openSessionsLocal}
                >
                  Skip &amp; Open Oysterun
                </button>
                <button
                  id="setup-phone-next-btn"
                  type="button"
                  className="oysterun-setup-btn-primary"
                  onClick={() => void enterStep2B()}
                >
                  I have the Oysterun App →
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div data-oysterun-setup-step="phone-pair">
            <h1>Open Oysterun App &amp; tap Scan QR Code</h1>
            {step2bLoading ? (
              <p className="oysterun-setup-lead">Preparing pairing code…</p>
            ) : step2bQr?.qr_svg_data_uri ? (
              <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-qr="true">
                <img
                  id="setup-pair-qr-image"
                  src={step2bQr.qr_svg_data_uri}
                  alt="Oysterun Host pairing QR code"
                />
                <div className="oysterun-setup-hint">
                  Scan inside the Oysterun mobile app. Expires at {step2bQr.expires_at || '--'}.
                </div>
              </div>
            ) : (
              <div className="oysterun-setup-qr-box" data-oysterun-setup-pair-shell="true">
                <strong>Enable Remote Access to pair your phone</strong>
                <div className="oysterun-setup-hint">
                  This Host is currently running in <strong>Local only</strong> mode. Sign in with
                  Apple or Google in Host Preferences to bind this Host and enable Remote Access.
                </div>
                <button
                  id="setup-open-account-remote-btn"
                  type="button"
                  className="oysterun-setup-btn-primary"
                  onClick={() => {
                    showOysterunShellNotice(
                      'Sign in under Account & Remote to enable Remote Access.'
                    );
                    navigate('/app/settings#host-preferences-account-section');
                  }}
                >
                  Sign in in Host Preferences
                </button>
              </div>
            )}
            <div className="oysterun-setup-actions" style={{ justifyContent: 'space-between' }}>
              <button
                id="setup-pair-back-btn"
                type="button"
                className="oysterun-setup-btn-secondary"
                onClick={() => setStep('step2a')}
              >
                ← Back
              </button>
              <button
                id="setup-pair-open-local-btn"
                type="button"
                className="oysterun-setup-btn-secondary"
                onClick={openSessionsLocal}
              >
                Open Oysterun
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
