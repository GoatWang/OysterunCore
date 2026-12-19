/**
 * P847 / P849: Explicit Host capability flags advertised to Oysterun Cloud on
 * device registration and heartbeat. Cloud gates protocol features on these
 * explicit boolean capabilities rather than inferring from version strings.
 */

export const HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN = "single_hop_account_login";

export const HOST_ADVERTISED_CAPABILITIES = Object.freeze({
  [HOST_CAPABILITY_SINGLE_HOP_ACCOUNT_LOGIN]: true,
});
