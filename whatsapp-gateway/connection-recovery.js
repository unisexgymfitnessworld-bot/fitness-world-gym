import { DisconnectReason } from "@whiskeysockets/baileys";

export function connectionRecovery(statusCode) {
  switch (statusCode) {
    case DisconnectReason.loggedOut:
      return "pair";
    case DisconnectReason.restartRequired:
      return "restart";
    case DisconnectReason.connectionReplaced:
    case DisconnectReason.forbidden:
    case DisconnectReason.multideviceMismatch:
      return "pause";
    default:
      // Baileys calls HTTP 500 "badSession", but it is a server error.
      return "retry";
  }
}
