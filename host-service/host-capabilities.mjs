/**
 * P847 / P849 / P851: Explicit Host capability flags advertised to Oysterun Cloud on
 * device registration and heartbeat. Cloud gates protocol features on these
 * explicit boolean capabilities rather than inferring from version strings.
 *
 * P851 Step 1: Host stops advertising legacy `single_hop_account_login` and
 * advertises `zero_trust_host_login` instead.
 */

export const HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN = "single_hop_account_login";
export const HOST_CAPABILITY_ZERO_TRUST_HOST_LOGIN = "zero_trust_host_login";

export const HOST_ADVERTISED_CAPABILITIES = Object.freeze({
  [HOST_CAPABILITY_ZERO_TRUST_HOST_LOGIN]: true,
});
