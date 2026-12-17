import React from 'react';
import {
  OYSTERUN_TRAFFIC_LIMIT_TEXT,
  OYSTERUN_TRAFFIC_LIMIT_TITLE,
  getOysterunTrafficLimitHostUrl,
} from '../../oysterunTrafficLimit';
import { TrafficLimitIncreaseLine } from '../../TrafficLimitIncreaseLine';

// P781: a Usage tab whose read the Relay refused because the Oysterun traffic is used up shows the Relay page's
// explanation (the same card as Tunnel Traffic), not "could not be loaded" or a provider-check failure.
export function OysterunTrafficLimitCard({ tab }: { tab: string }) {
  return (
    <div className="tt-notice over" role="alert" data-oysterun-usage-traffic-limit={tab}>
      <strong>{OYSTERUN_TRAFFIC_LIMIT_TITLE}</strong>
      {OYSTERUN_TRAFFIC_LIMIT_TEXT}
      <TrafficLimitIncreaseLine bucket="oysterun" hostUrl={getOysterunTrafficLimitHostUrl()} />
    </div>
  );
}
