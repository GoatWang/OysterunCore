export const CODEX_PLUGIN_PREFETCH_OVERRIDE =
  "features.plugin_discovery_prefetch=false";

export function codexAppServerArgs(extraArgs = []) {
  return [
    "app-server",
    "-c",
    CODEX_PLUGIN_PREFETCH_OVERRIDE,
    "--listen",
    "stdio://",
    ...extraArgs,
  ];
}
