import React from 'react';
import {
  TRAFFIC_LIMIT_INCREASE_EMAIL,
  TrafficLimitIncreaseParams,
  buildTrafficLimitIncreaseMailto,
} from './trafficLimitIncrease';

// P787: inline sentence added inside existing notices and Usage cards (AGENTS.md Notice Style: no new notice component).
export function TrafficLimitIncreaseLine(
  props: TrafficLimitIncreaseParams & { className?: string; testId?: string }
) {
  const href = buildTrafficLimitIncreaseMailto(props);
  return (
    <span
      className={props.className}
      data-testid={props.testId || `oysterun-traffic-increase-${props.bucket}`}
      style={{ display: 'block', marginTop: 4, overflowWrap: 'anywhere' }}
    >
      Need more traffic? Email{' '}
      <a
        href={href}
        data-oysterun-traffic-increase-link={props.bucket}
        style={{ color: 'inherit', textDecoration: 'underline', overflowWrap: 'anywhere' }}
      >
        {TRAFFIC_LIMIT_INCREASE_EMAIL}
      </a>{' '}
      with your reason to request an increase.
    </span>
  );
}
