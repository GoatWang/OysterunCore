import React, { useCallback, useEffect, useState } from 'react';

import { oysterunHostPageErrorText, requestOysterunSessionSurface } from '../../OysterunHostClient';
import { showOysterunShellNotice } from '../../OysterunShellNotice';
import { SharedHostFrame } from '../shared/SharedHostFrame';
import { useHostPreferencesSubRouteDraftGuard } from './hostPreferencesDraftHandoff';

type WindowUsage = Record<string, number | null | undefined>;
type VoiceUsage = { generated_at?: string; windows?: Record<string, WindowUsage> };

const metrics: Array<[string, string, 'number' | 'duration' | 'latency' | 'cost']> = [
  ['Requests', 'request_count', 'number'],
  ['Successful transcriptions', 'successful_transcriptions', 'number'],
  ['Failed requests', 'failed_requests', 'number'],
  ['Token tests', 'token_tests', 'number'],
  ['Recorded audio', 'recorded_duration_ms', 'duration'],
  ['Input tokens', 'input_tokens', 'number'],
  ['Output tokens', 'output_tokens', 'number'],
  ['Total tokens', 'total_tokens', 'number'],
  ['Average provider latency', 'average_provider_latency_ms', 'latency'],
  ['Estimated cost', 'estimated_cost_nano_usd', 'cost'],
  ['Requests not included in cost', 'unknown_cost_requests', 'number'],
];

// beta.32 formatVoiceInputUsageTokens / Cost / Duration and getVoiceInputUsageDetailRows.
function format(value: number | null | undefined, kind: string): string {
  if (kind === 'latency') {
    return value === null || value === undefined ? '--' : `${format(value, 'number')} ms`;
  }
  const normalized = Number(value);
  if (kind === 'cost') {
    return `US$${(Number.isFinite(normalized) ? Math.max(0, normalized) / 1_000_000_000 : 0).toFixed(6)}`;
  }
  if (kind === 'duration') {
    if (!Number.isFinite(normalized) || normalized <= 0) return '0 s';
    const seconds = normalized / 1000;
    if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
    const minutes = seconds / 60;
    if (minutes < 60) return `${minutes.toFixed(1)} min`;
    return `${(minutes / 60).toFixed(1)} hr`;
  }
  return Number.isFinite(normalized) ? Math.max(0, Math.round(normalized)).toLocaleString('en-US') : '0';
}

export function VoiceInputUsageSurface() {
  const hostPreferencesGuard = useHostPreferencesSubRouteDraftGuard('voice-input-usage', true);
  const [usage, setUsage] = useState<VoiceUsage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => {
    setError('');
    setLoading(true);
    void requestOysterunSessionSurface<VoiceUsage>('/dev/preferences/voice-input/usage')
      .then(setUsage)
      .catch((reason) => setError(oysterunHostPageErrorText(reason)))
      .finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    if (error) {
      showOysterunShellNotice(error, {
        error: true,
        action: { label: 'Retry', onClick: load },
      });
    }
  }, [error, load]);

  const windows = ['24h', '7d', '30d'];
  return (
    <SharedHostFrame title="Voice Input Usage" backPath="/app/settings">
      <section
        id="voice-input-usage-view"
        className="view view-page-scroll active"
        data-oysterun-voice-input-usage-page="true"
        data-oysterun-voice-input-usage-frontend="react"
      >
        <div className="page-screen">
          <section className="panel page-form-panel voice-input-usage-page">
            <div className="field-hint" id="voice-input-usage-generated-at">
              {usage?.generated_at
                ? `Updated ${new Date(usage.generated_at).toLocaleString()}`
                : loading
                ? 'Loading usage...'
                : ''}
            </div>
            <div
              className={`voice-input-usage-table-wrap${usage ? '' : ' hidden'}`}
              id="voice-input-usage-table-wrap"
            >
              <table className="voice-input-usage-table">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    <th scope="col">24 hours</th>
                    <th scope="col">7 days</th>
                    <th scope="col">30 days</th>
                  </tr>
                </thead>
                <tbody id="voice-input-usage-table-body">
                  {usage
                    ? metrics.map(([label, key, kind]) => (
                        <tr key={key}>
                          <th scope="row">{label}</th>
                          {windows.map((windowId) => (
                            <td key={windowId}>{format(usage.windows?.[windowId]?.[key], kind)}</td>
                          ))}
                        </tr>
                      ))
                    : null}
                </tbody>
              </table>
            </div>
            {error ? <div className="empty-state">Voice Input usage is unavailable.</div> : null}
          </section>
        </div>
      </section>
      {hostPreferencesGuard.blocker}
      {hostPreferencesGuard.dialog}
    </SharedHostFrame>
  );
}
