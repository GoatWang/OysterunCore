// Byte amounts as Host Preferences "Managed Relay Usage" shows them (binary units, one decimal), shared with the
// Token Usage "Tunnel Traffic" tab (P594) so both pages show the same numbers.
export const formatOysterunBytes = (bytes: number): string => {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
};
