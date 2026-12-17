// P681 (verify R1, P509 unchanged): when the app body (matrix-entry) fails to load, React's lazy() throws its load
// error instead of showing the Suspense loading card, which left a blank page. For that error only, this shows the
// app body's loading card, where the P509 watch (index.html) shows "could not load" with Reload. Any other error
// goes on to the parent as before.
import React, { ReactNode } from 'react';
import { OysterunPageLoadingCard } from './OysterunPageLoadingCard';

export class OysterunAppBodyLoadBoundary extends React.Component<
  { isLoadError: (error: unknown) => boolean; children: ReactNode },
  { error: unknown }
> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (this.props.isLoadError(error)) return <OysterunPageLoadingCard watchPageLoad />;
    throw error;
  }
}
