/**
 * Shared IPC command contract.
 *
 * The `gi:invoke` channel carries a flat `name → handler` table, so at runtime
 * every command is just `(args: unknown) => unknown`. This module layers an
 * *optional* type-safe view over that table: commands listed in `CommandMap`
 * get their arguments and results checked on both sides of IPC, while every
 * other command keeps the legacy `unknown` path.
 *
 * The map is deliberately small. Porting the ~545 catalog names to typed
 * contracts is incremental: add one entry here, then type its handler with
 * `registerTypedCommand` (main) and call it through the typed `invoke<K>`
 * overload (renderer). Nothing here exists at runtime — every import of this
 * module uses `import type`.
 */
import type { BackupArchiveSummary, BackupOutcome } from "../src/types/backup";
import type { Game } from "../src/types/game";
import type { GameNote } from "../src/types/gameNote";
import type { PortsCatalog } from "../src/types/port";
import type { SavesSettings, SavesSummary } from "../src/types/saves";
import type { Shelf } from "../src/types/shelf";
import type {
  ResolverBrowserState,
  ResolverCaptureView,
} from "./resolver";

/** The shape every entry in {@link CommandMap} must have. */
export interface CommandSpec<Args = unknown, Result = unknown> {
  args: Args;
  result: Result;
}

/** Arguments accepted by `launch_game` (the game launcher reads extra keys too). */
export interface LaunchGameArgs {
  gameId: string;
  [key: string]: unknown;
}

/** Arguments accepted by `backup_create`. `filePath` is a legacy alias. */
export interface BackupCreateArgs {
  targetPath?: string;
  filePath?: string;
  domains?: string[];
  note?: string;
}

/** A key-store failure. The caller must not create or rotate an identity. */
export interface NostrIdentityErrorResult {
  status: "error";
  error: string;
}

/** Result of reading the encrypted Nostr private key from Electron main. */
export type NostrPrivkeyLoadResult =
  | { status: "missing" }
  | { status: "ok"; privateKey: string }
  | NostrIdentityErrorResult;

/** Result of persisting the encrypted Nostr private key in Electron main. */
export type NostrPrivkeySaveResult =
  | { status: "ok" }
  | NostrIdentityErrorResult;

/**
 * Renderer-facing contract for the typed subset of commands.
 *
 * Keys are literal command names; values pair the argument object with the
 * resolved result. A command missing from this map is not "unsafe" — it simply
 * falls back to `invoke(cmd: string): Promise<unknown>`.
 */
export interface CommandMap {
  // Library
  load_games: CommandSpec<undefined, Game[]>;
  load_games_summary: CommandSpec<undefined, Game[]>;
  get_game_detail: CommandSpec<{ id: string; gameId?: string }, Game | null>;

  // Launch
  launch_game: CommandSpec<LaunchGameArgs, string>;
  force_close_game: CommandSpec<{ gameId: string }, null>;

  // Notes
  load_game_notes: CommandSpec<{ gameId: string; game_id?: string }, GameNote[]>;
  save_game_note: CommandSpec<{ note: GameNote }, GameNote>;

  // Shelves
  shelves_list: CommandSpec<undefined, Shelf[]>;
  shelves_save: CommandSpec<{ shelf: Shelf }, Shelf>;

  // Saves
  saves_get_settings: CommandSpec<undefined, SavesSettings>;
  saves_set_settings: CommandSpec<{ settings: SavesSettings }, SavesSettings>;
  saves_summary: CommandSpec<undefined, SavesSummary>;

  // Backup
  backup_create: CommandSpec<BackupCreateArgs, BackupOutcome>;
  backup_list_archives: CommandSpec<
    { customDir?: string; custom_dir?: string },
    BackupArchiveSummary[]
  >;

  // Overlay
  overlay_show: CommandSpec<{ collapsed?: boolean }, null>;
  overlay_hide: CommandSpec<undefined, null>;
  overlay_set_opacity: CommandSpec<{ opacity: number }, boolean>;

  // Ports
  get_ports_catalog: CommandSpec<undefined, PortsCatalog>;

  // Friends identity (the private key is decrypted only in main and returned
  // over IPC for in-memory signing; it is never persisted by the renderer).
  get_friends_nostr_privkey: CommandSpec<undefined, NostrPrivkeyLoadResult>;
  set_friends_nostr_privkey: CommandSpec<{ hex: string }, NostrPrivkeySaveResult>;

  // GameIndex Browser resolver chrome and capture tray.
  resolver_get_state: CommandSpec<undefined, ResolverBrowserState | null>;
  resolver_navigate: CommandSpec<{ url: string }, null>;
  resolver_set_save_path: CommandSpec<{ path?: string }, string>;
  resolver_register_link: CommandSpec<
    { url: string; filename?: string },
    ResolverCaptureView | null
  >;
  resolver_request_capture: CommandSpec<
    { url: string; filename?: string; assumeDownload?: boolean },
    ResolverCaptureView | null
  >;
  resolver_confirm_capture: CommandSpec<{ captureId: string }, null>;
  resolver_dismiss_capture: CommandSpec<{ captureId: string }, null>;
  resolver_retry_capture: CommandSpec<{ captureId: string }, null>;
  resolver_confirm_session_capture: CommandSpec<
    { sessionId: string; captureId: string },
    null
  >;
  resolver_dismiss_session_capture: CommandSpec<
    { sessionId: string; captureId: string },
    null
  >;
  resolver_retry_session_capture: CommandSpec<
    { sessionId: string; captureId: string },
    ResolverCaptureView | null
  >;
  resolver_set_session_save_path: CommandSpec<
    { sessionId: string; path?: string },
    string
  >;
  resolver_set_session_auto_extract: CommandSpec<
    { sessionId: string; autoExtract: boolean },
    null
  >;
  resolver_focus_session: CommandSpec<{ sessionId: string }, null>;
  resolver_close: CommandSpec<undefined, null>;
}

/** Every command name covered by the typed contract. */
export type CommandName = keyof CommandMap & string;

/** Argument object for a typed command. */
export type Args<K extends CommandName> = CommandMap[K]["args"];

/** Resolved result for a typed command. */
export type Result<K extends CommandName> = CommandMap[K]["result"];
