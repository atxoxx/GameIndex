/** Friends / Nostr commands (private key + friend database document). */
import { registerCommands, registerTypedCommand, type CommandHandler } from "../ipc";
import {
  getNostrPrivkey,
  loadFriendsDb,
  saveFriendsDb,
  setNostrPrivkey,
} from "../features/friends/store";

export const friendsCommands: Record<string, CommandHandler> = {
  load_friends_db: () => loadFriendsDb(),

  save_friends_db: (args) => {
    saveFriendsDb(args.content);
    return null;
  },
};

export function registerFriendsCommands(): void {
  registerCommands(friendsCommands, { override: true });

  // Identity results are discriminated unions so the renderer can distinguish
  // a genuinely missing key from a keychain/database failure.
  registerTypedCommand("get_friends_nostr_privkey", () => getNostrPrivkey(), {
    override: true,
  });
  registerTypedCommand(
    "set_friends_nostr_privkey",
    (args) => setNostrPrivkey(args.hex),
    { override: true },
  );
}
