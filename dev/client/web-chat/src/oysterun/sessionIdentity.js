export function folderAgentId(folder) {
  const basename = folder.split('/').filter(Boolean).pop() || '';
  return basename.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
}

export function generatedSessionName(folder) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const random = crypto.getRandomValues(new Uint8Array(5));
  return folderAgentId(folder) + '-' + Array.from(random, byte => alphabet[byte % alphabet.length]).join('');
}
