/**
 * Whether this computer has Messages to read. The Messages app is macOS's;
 * tests point PHAETHON_MESSAGES_DB at a fake chat.db. Elsewhere Phaethon leaves
 * Messages out (Settings, the buttons under a reply, the app guide) instead of
 * showing it as unavailable.
 */
export function messagesHere(): boolean {
  return process.platform === "darwin" || Boolean(process.env.PHAETHON_MESSAGES_DB);
}
