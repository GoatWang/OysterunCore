// P541: which providers the Session Setup runtime picker offers. An installed
// provider is offered; an Antigravity CLI (agy) that needs an update is also
// offered, so its reason can be read (Start stays disabled). Every other
// provider that is not installed, including an update-required Grok, stays out.
export type PickerProvider = {
  id: string;
  installation?: { state?: string } | null;
};

export const agyUpdateRequired = (provider?: PickerProvider | null): boolean =>
  provider?.id === 'agy' && provider.installation?.state === 'update_required';

export const sessionSetupPickerProviders = <T extends PickerProvider>(
  providers: T[],
  { resume, selectedId, installed }: { resume: boolean; selectedId: string; installed: (provider: T) => boolean }
): T[] =>
  resume
    ? providers.filter((entry) => entry.id === selectedId)
    : providers.filter((entry) => installed(entry) || agyUpdateRequired(entry));
