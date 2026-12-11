# Backend command porting notes (Electron / Node)

> **Status: the port is done.** `commandCatalog.ts` lists 574 command names;
> 604 handlers are registered (including 30 outside the catalog), leaving 0
> rejecting stubs. The Battle.net / EA / Xbox / itch.io auth + settings + sync
> families — the beta local-library connectors — have real handlers:
> `commands/integrations.ts` expands `BETA_KEYS` (4 stores × 6 verbs) over the
> local scanners in `features/integrations/betaStores.ts`. Everything in the
> catalog, including game launch, metadata, downloads, stores, saves, backups,
> capture, plugins and achievements, has a real handler.
>
> The tables below describe the **first wave** of the port and are kept for the
> command-contract details. Later passes added emulators/ROMs, the save engine,
> whole-app backups, capture/reels, media, store extras, plugins, achievements,
> MO2/mod compatibility and friends/Nostr. Where present, per-feature notes live
> in `electron/main/features/*/README.md`.

The authoritative name list is `commandCatalog.ts`, mirrored in plain text by
`COMMANDS.txt`. The live stub set is `getStubbedCommandNames()` in
`commands/index.ts` and is snapshotted in `STUBS_BY_AREA.md`. Regenerate both
mirrors with `node scripts/generate-command-catalog.mjs --write` after adding or
removing handlers.

To inspect a command's actual return shape, use the boot smoke harness:
`GI_SMOKE_TEST=1 GI_SMOKE_COMMANDS=launch_game|fetch_url npx electron out/main/index.cjs`
(separate names with `|`, not commas). Set `GI_SMOKE_DUMP=1` to write the live
stub list to `%TEMP%\gameindex-stubs.txt`.

> Some commands (30 handlers) are registered by a real handler but intentionally
> live outside the catalog (internal `__*` probes plus `load_games`, `save_games`,
> `open_path`/`open_url`, the itch browsing helpers, `saves_cancel_operation`,
> the typed `resolver_*` session commands, `cache_webgame_cover`,
> `get_port_releases` and the `overlay_set_hit_shape` /
> `overlay_save_profile_for_current_game` helpers). They work at runtime and
> external tooling can keep calling them; the generator reports them instead of
> adding them automatically.

## Persistence

Domains live in one SQLite file each under `<userData>/db/`
(Windows: `%APPDATA%\gameindex\db`). The first-wave JSON documents
(`library.json`, `sessions-db.json`, `game-notes.json`, `shelves.json`,
`wishlist_cache.json`, `saves.json`, …) were replaced by real tables; the legacy
files are parked under `<userData>/json-backup-<timestamp>/`, not re-imported.

The complete legacy-file → database → storage map is
[`electron/main/state/STORAGE.md`](../state/STORAGE.md). A few files intentionally
stay files: `app-settings.json` (read before `app.whenReady()`), `overlay.json`
(owned by `surfaces/`) and throw-away `cache/metadata/*`. Commands keep the old
document-shaped argument and return contracts, so the renderer did not change.

## Implemented commands

Status legend: **impl** = real handler in this pass, **existing** = real handler
that was already in `commands/index.ts` before this pass.

### Game library — `commands/library.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `load_games_summary` | impl | Every library row minus the heavy arrays (`screenshots`, `videos`, `similarGames`, `releases`, `igdbReviews`, `languageSupports`, `steamAchievements`), matching the Rust summary projection. |
| `load_games` | impl | Full document contents, stored order. Not in the generated catalog but registered. |
| `get_game_detail` | impl | Full row by `id`; `null` when absent. |
| `save_games` | impl | Replaces the whole library. Returns `{ written, deleted }`. Not in the generated catalog but registered. |
| `save_games_subset` | impl | Merge by id; provided rows are shallow-merged over their stored record, other rows untouched. Returns `{ written, deleted: 0 }`. |
| `save_game` | impl | Single-row upsert used by enrichment; merge-by-id so a summary row cannot erase heavy fields. |
| `patch_game` | impl | Sparse merge. Ignores `screenshots`/`videos`/`similarGames`/`releases`/`igdbReviews`/`languageSupports`/`steamAchievements`, `compatibility` and `id`, mirroring `patch_game_blocking`. |
| `patch_games_batch` | impl | Internal transactional bulk patch. Accepts `{ patches: [{ id, patch }] }`, applies the same guard as `patch_game`, and returns `{ written, deleted: 0 }`. |
| `delete_games` | impl | Removes by id; returns `null`. |
| `update_game_last_played` | impl | Session-end targeted `lastPlayed` stamp. |
| `delete_rom_file` | impl | Looks up `romPath`, reports/removes the file (best effort) and deletes the row. Mirrors `emulation.rs`. |
| `unlink_rom_file` | impl | Deletes the library row without touching the file. |

### Targeted cache writes

| Command | Status | Notes |
| --- | --- | --- |
| `save_achievements_batch` | impl | Accepts `{ entries: [{ gameId, data }] }`, where each `data` is the same JSON string as `save_achievement`. Validates every entry before writing, merges all rows in one repository transaction, and returns the numeric written count. |
| `save_store_cache_patch` | impl | Accepts `{ categories?, detailCache?, evictions?: { categories?, details? } }`. Category keys and detail slugs are persisted verbatim; entries are `{ data, fetchedAt? }`, with one `Date.now()` fallback per patch. Upserts and evictions commit atomically; returns `{ categories, details }` written counts. Full `save_store_cache` replacement remains unchanged. |

### Sessions — `commands/sessions.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `get_sessions` | impl | Finished rows only, newest `startedAtMs` first, `metricsJson.samples` stripped (Rust `list_all_light` contract). |
| `get_session_samples` | impl | `[{ id, samples }]` for requested ids that actually carry curves. |
| `insert_session` | impl | Legacy/manual-session insert; computes `endedAtMs = startedAtMs + elapsedSeconds*1000`, returns numeric id. |
| `delete_session` | impl | Returns rows removed. |
| `delete_sessions_for_game` | impl | Returns rows removed. |
| `relink_sessions_for_game` | impl | Rewrites `gameId`/`gameName`, returns rows updated. |
| `load_sessions` | impl | Read-only read of the legacy `sessions.json` (returns `"[]"` when absent). |

### Notes — `commands/notes.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `load_game_notes` | impl | Pinned first, then newest `updatedAt`. |
| `search_game_notes` | impl | Case-insensitive match over title, content and tags; empty query = recent; limit clamped to 1–200 (default 80). |
| `save_game_note` | impl | Generates id/`createdAt`, always refreshes `updatedAt`, preserves `createdAt` on edit. Returns the normalized row. |
| `delete_game_note` | impl | Returns rows removed (idempotent). |
| `delete_game_notes_for_game` | impl | Cascaded when a game is removed from the library. |

### Smart shelves — `commands/shelves.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `shelves_list` | impl | Drag order (`position`, then `createdAt`). |
| `shelves_save` | impl | Generates id/defaults, appends new rows, keeps 30-shelf cap, refreshes `updatedAt`. |
| `shelves_delete` | impl | Returns rows removed. |
| `shelves_reorder` | impl | Writes `position = index`. |
| `shelves_completions` | impl | `[gameId, completedAt][]` tuples. |
| `shelves_set_completion` | impl | `completedAt === 0` clears; otherwise upserts. |

### Wishlist — `commands/wishlist.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `load_wishlist` | impl | Always returns valid JSON (`{"entries":{}}` on first run), matching the SQL DAO’s string contract. |
| `save_wishlist` | impl | Validates the JSON document and replaces `wishlist_cache.json`. |

### Save backups (configuration only) — `commands/saves.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `saves_get_settings` | impl | Real Rust defaults; empty `backupDir` resolves to `userData/save_backups`. |
| `saves_set_settings` | impl | Normalizes, clamps retention to 1000, returns the stored value. |
| `saves_summary` | impl | Computes counts/bytes from the stored location/backup arrays; first run is a real empty summary. |
| `saves_list_locations` | impl | Per-game stored locations (empty until detection/manual add lands). |
| `saves_list_all_locations` | impl | All stored locations. |
| `saves_location_health` | impl | Probes `fs.existsSync` for each location, optionally scoped to a game. |
| `saves_open_path` | impl | Opens an arbitrary path via `shell.openPath`. |
| `saves_open_location` | impl | Opens the recorded folder (or its parent when it is a file). |
| `saves_open_backup` | impl | Finds the backup and opens its folder. |

The detection/backup/restore engine (`saves_detect_*`, `saves_backup_*`,
`saves_restore_backup`, `saves_add_location`, …) landed in a later pass and is
implemented in `commands/savesEngine.ts` (plus `commands/saves.ts` for the
configuration/list/summary helpers). `saves_cancel_operation` is registered by
the engine but lives outside the catalog.

### Setup wizard — `commands/setup.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `setup_get_state` | impl | Reads `app-settings.json` key `setup_wizard_v1`; missing = default (not completed). |
| `setup_set_state` | impl | Persists the normalized state. |

### Settings / small kv — `commands/settings.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `get_launcher_settings` | impl | Camel-case object the Settings page hydrates: close-to-tray, minimize-on-launch, restore-on-exit, disable-elevation-prompts, startup-splash. |
| `is_autostart_enabled` | impl | Actual OS login-item state via `app.getLoginItemSettings()`. |
| `set_metrics_config` | impl | Persists the telemetry config object; read at launch in `features/compatibility/launch.ts` and `features/compatibility/steamLaunchOptions.ts`. |
| `bigscreen_prefs_get` | impl | Returns the stored opaque JSON string or `null`. |
| `bigscreen_prefs_set` | impl | 8 KB cap, stored verbatim. |
| `sources_list` | impl | Returns `[]` in `commands/settings.ts`; the store registrar overrides it with the real `listSources()` from `sources.db`. |
| `download_history_get` | impl | Returns `[]` in `commands/settings.ts`; the download registrar overrides it with the real `getDownloadManager().history()`. |

Theme/accent/language getters and setters, splash/window helpers, tray/startup
toggles and updater placeholders are **existing** handlers in
`commands/index.ts` and were left in place.

### System / filesystem — `commands/system.ts`, `commands/files.ts`

| Command | Status | Notes |
| --- | --- | --- |
| `get_system_ram_gb` | impl | `os.totalmem()` rounded to GB. |
| `get_system_info` | impl | CPU model + RAM + every GPU (sysfs/pci.ids on Linux, WMI on Windows, system_profiler on macOS). |
| `detect_gpus` | impl | Cached GPU list from `features/hardware/detect` (PCI id/slot + Vulkan UUID/index on Linux). |
| `refresh_hardware` | impl | Clears the cached hardware summary so the next probe re-detects. |
| `get_platform` | impl | `windows` / `linux` / `macos` / `unknown`. |
| `check_paths_exist` | impl | Parallel `fs.access` probe, `true` = exists. |
| `disk_usage` | impl | `fs.statfs` → `{ total, free, available }`. Empty path probes `userData`. |
| `resolve_mounts` | impl | Resolves each path to its volume root; Windows-first (`device`/`fileSystem` empty strings). |
| `measure_path_size` | impl | File size, or recursive byte sum (symlinks skipped, partial sums kept). |
| `detect_game_size` | impl | `rootOverride`, else walks up to 8 parents for a folder named after the game, else the exe’s parent. Steam-appid resolution is not ported. |
| `scan_leftover_folders` | impl | One directory level per root, reserved-name filter, 60 measured folders, 100 results, byte-descending. |
| `get_exe_file_version` | impl | Pure-Node PE reader: PE/optional-header/resource-directory walk, `ProductVersion` → `FileVersion` string → fixed version block. Verified against `notepad.exe`/`explorer.exe`. |
| `detect_game_version` | impl | GOG `goggame-*.info`, folder manifests (`version.txt`, `build.info`, `version.json`, `build.json`, `package.json`), direct exe PE version, then a size-ordered candidate-exe scan. No Steam/Epic manifest lookup. |
| `storage_history_load` | impl | Bounded maintenance-history document. |
| `storage_history_record` | impl | De-dupes by event id, caps at 500 events. |
| `storage_history_snapshot` | impl | Collapses same-day samples, caps at 260 snapshots. |
| `storage_history_clear` | impl | Writes an empty history. |

## Shape / behaviour decisions

- **Summary vs full records.** The library store keeps the full records the
  renderer sends. `load_games_summary` strips the same seven heavy fields the
  Rust `load_games_summary` did; `get_game_detail` returns the full row.
- **Subset writes preserve detail.** `save_games_subset` and `save_game` merge
  the incoming row over the stored one (`{ ...stored, ...incoming }`). Keys whose
  value is `undefined` are treated as absent (the renderer explicitly sets
  stripped heavy arrays to `undefined`, while Tauri’s JSON IPC dropped such keys
  before Rust saw them). This is safer than a full-row replacement for
  summary-only rows and still writes every field a detail-loaded row carries.
- **`patch_game` mirrors the Rust guard.** Heavy media keys, `compatibility`
  and `id` are never written by a patch. `null` clears a field; `undefined` is
  treated as absent, matching Tauri’s JSON serialization.
- **First-run boot is never blocked.** A missing or unreadable domain database is
  created with an empty schema synchronously on first access; legacy JSON files
  are parked rather than imported (see `state/STORAGE.md`).
- **Sessions.** Numeric auto-increment ids, finished rows only in `get_sessions`,
  newest-first, metric samples stripped. The `sessions` domain is SQLite now;
  the legacy `sessions.json` reader (`load_sessions`) is kept for callers that
  still use it.
- **Saves settings default shape.** Same field names/defaults as
  `SavesSettings`; the resolved `backupDir` is reported but only persisted when
  the renderer calls `saves_set_settings`.
- **GPU detection.** Implemented in `features/hardware/detect`: Linux reads
  `/sys/class/drm` and names adapters from `pci.ids`, enriching VRAM with
  `nvidia-smi`/sysfs and UUIDs with `vulkaninfo`; Windows uses
  `Win32_VideoController`; macOS uses `system_profiler`. The summary is cached
  until `refresh_hardware`.
- **Storage is SQLite per domain.** `better-sqlite3` backs the game, session,
  note, shelf, wishlist, save, news, plugin, mod and other domains. The legacy
  Rust DAO is a behavioural reference, not a runtime dependency. See
  `state/STORAGE.md` for the file → database map.
- **Progress / long work.** Commands that walk disk (`measure_path_size`,
  `detect_game_size`, `scan_leftover_folders`) are async and yield between
  directories. Later workstreams added throttled progress events for backups
  (`backup-progress`), runner installs, downloads and the save engine
  (`saves-progress`).

## Known gaps / stubs

No catalog names lack a real handler (0 stubs). The six-command
auth/settings/sync family for each of the four beta local-library connectors
(`battlenet_*`, `ea_*`, `xbox_*`, `itch_*` — `is_authenticated`, `get_settings`,
`save_settings`, `start_login`, `sync_library`, `logout`) is implemented:
`commands/integrations.ts` registers it by expanding `BETA_KEYS` over the local
scanners in `features/integrations/betaStores.ts`, and the generator expands the
same cross-product so the stub audit stays honest. The authoritative,
regenerated list is in [`STUBS_BY_AREA.md`](./STUBS_BY_AREA.md). Examples that
were stubbed in the first wave but are now real include
`launch_game`, `force_close_game`, `fetch_url`, `search_game_metadata`,
`download_image`, `torrent_*`, `debrid_*`, `saves_backup_game`,
`get_achievement_overview`, `retro_*`, `list_emulators`, `mods_*`, `mo2_*`,
`backup_create`, `crashlog_*`, `plugins_*`, `friends_*` and `news_*`.

For work that is still *planned* rather than stubbed (Flatpak, theme editor v2,
broader plugin hooks, performance/user tags), see the roadmap in `README.md` and
`todo.md`.

## Verification

Run from the repository root:

```powershell
npm run typecheck
npm run build
```

`node scripts/generate-command-catalog.mjs` (no flags) reports the catalog,
handler and stub counts and prints the current stub list; use `--write` to
refresh `COMMANDS.txt` and `STUBS_BY_AREA.md`. The live runtime numbers are
printed by the smoke harness as `[smoke] commands: …`.
