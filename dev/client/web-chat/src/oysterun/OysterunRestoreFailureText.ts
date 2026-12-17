// P591 (Owner 2026-11-17, OOM option 2): readable restore-failure wording in the places that already show it — the
// Session row's "Restore failed" tag and the Host Preferences restore line. Out of memory is stated only when the Host
// confirmed it (Linux cgroup oom_kill); otherwise "Suspected out of memory". No new control or notice.

const OUT_OF_MEMORY = 'provider_runtime_exited_suspected_out_of_memory';

const REASONS: Record<string, string> = {
  provider_runtime_exited: 'The provider could not resume this Session',
  provider_runtime_restore_failed: 'The provider could not resume this Session',
  provider_runtime_resume_start_failed: 'The provider could not resume this Session',
  provider_sign_in_required: 'The provider needs you to sign in again',
  agent_folder_missing: 'Its folder no longer exists',
  missing_agent_folder: 'Its folder is not recorded',
  provider_resume_metadata_missing: 'It has no saved conversation to resume',
  provider_resume_unsupported: 'Its provider cannot resume Sessions',
  provider_adapter_unavailable: 'Its provider is not available on this Host',
  restore_timeout: 'It did not become ready in time',
};

/** The Session row tag: the out-of-memory reason when that is why it stopped, else "Restore failed". */
export function oysterunRestoreFailureTag(reason: string | null | undefined, oomConfirmed?: boolean): string {
  if (reason === OUT_OF_MEMORY) return oomConfirmed === true ? 'Out of memory' : 'Suspected out of memory';
  return 'Restore failed';
}

/** The Host Preferences restore line: a readable reason instead of the Host's code (an unknown code is shown as is). */
export function oysterunRestoreFailureReason(reason: string | null | undefined, oomConfirmed?: boolean): string {
  if (reason === OUT_OF_MEMORY) return oomConfirmed === true ? 'Out of memory' : 'Suspected out of memory';
  if (!reason) return 'Unknown reason';
  return REASONS[reason] ?? reason;
}
