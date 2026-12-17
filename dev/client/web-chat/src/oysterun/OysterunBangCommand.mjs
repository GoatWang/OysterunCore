// P475 (Owner 2026-11-08): `!!` interrupts and `!command` runs a terminal command; a
// message starting with `![` is Markdown (an image) and stays a normal message.
// The text arrives trimmed, so leading spaces do not change the decision.
export function isOysterunBangBangInterruptCommand(plainText) {
  return plainText.startsWith('!!');
}

export function getOysterunSingleBangTerminalCommand(plainText) {
  if (!plainText.startsWith('!') || plainText.startsWith('!!') || plainText.startsWith('![')) {
    return undefined;
  }
  const command = plainText.slice(1).trim();
  return command.length > 0 ? command : undefined;
}
