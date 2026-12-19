export type ProviderOnboardingItem = {
  id: string;
  label: string;
  available?: boolean;
  authenticated?: boolean | null;
  auth_state?: string | null;
  installation?: {
    state?: string;
    reason?: string;
  };
};

export type ProviderAuthStatusPayload = {
  provider?: string;
  authenticated?: boolean | null;
  provider_auth?: {
    state?: string | null;
    authenticated?: boolean | null;
    supported?: boolean;
    message?: string;
  } | null;
};

export function mergeProviderAuthStatus(
  item: ProviderOnboardingItem,
  authPayload?: ProviderAuthStatusPayload | null
): ProviderOnboardingItem {
  const rawState = authPayload?.provider_auth?.state;
  const authState =
    typeof rawState === 'string' && rawState.trim() ? rawState.trim().toLowerCase() : null;
  const explicitAuth =
    typeof authPayload?.provider_auth?.authenticated === 'boolean'
      ? authPayload.provider_auth.authenticated
      : typeof authPayload?.authenticated === 'boolean'
        ? authPayload.authenticated
        : null;

  let authenticated: boolean | null = item.authenticated ?? null;
  if (explicitAuth === false || authState === 'required' || authState === 'unauthenticated') {
    authenticated = false;
  } else if (explicitAuth === true || authState === 'authenticated' || authState === 'ready') {
    authenticated = true;
  }
  return {
    ...item,
    auth_state: authState ?? item.auth_state ?? null,
    authenticated,
  };
}

export function classifyProviderOnboarding(providers: ProviderOnboardingItem[] | null): {
  installedProviders: ProviderOnboardingItem[];
  readyProviders: ProviderOnboardingItem[];
  signedOutProviders: ProviderOnboardingItem[];
  onboardingState: 'loading' | 'ready' | 'signed_out' | 'missing';
} {
  const installedProviders = (providers ?? []).filter(
    (item) => item.installation?.state === 'installed' || item.available === true
  );
  const signedOutProviders = installedProviders.filter(
    (item) =>
      item.authenticated === false ||
      item.auth_state === 'required' ||
      item.auth_state === 'unauthenticated'
  );
  const readyProviders = installedProviders.filter(
    (item) =>
      item.authenticated !== false &&
      item.auth_state !== 'required' &&
      item.auth_state !== 'unauthenticated'
  );
  const onboardingState: 'loading' | 'ready' | 'signed_out' | 'missing' =
    providers === null
      ? 'loading'
      : readyProviders.length > 0
        ? 'ready'
        : signedOutProviders.length > 0
          ? 'signed_out'
          : 'missing';
  return { installedProviders, readyProviders, signedOutProviders, onboardingState };
}
