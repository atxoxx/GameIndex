# Commands without a real handler (runtime stubs)

The backend registers a real handler for each implemented command and then
installs a rejecting stub for every `COMMAND_CATALOG` name that no handler
claimed (`electron/main/commands/index.ts`, `registerStubCommands`). The live
list is `getStubbedCommandNames()`; in a smoke run set `GI_SMOKE_DUMP=1` to
write it to `%TEMP%\gameindex-stubs.txt`. This file is a snapshot of that
same set, generated from the registrars by
`node scripts/generate-command-catalog.mjs --write`. Refresh it after adding
or removing command handlers.

**547 catalog names - 536 registered handlers (including 13 outside the catalog) = 24 stubs.**

> A stub rejects the call with
> `[gameindex] "<name>" is not implemented in the Electron build yet`.
> A name here means the renderer calls it but no backend feature owns it yet.

## battlenet (6)

- `battlenet_get_settings`
- `battlenet_is_authenticated`
- `battlenet_logout`
- `battlenet_save_settings`
- `battlenet_start_login`
- `battlenet_sync_library`

## ea (6)

- `ea_get_settings`
- `ea_is_authenticated`
- `ea_logout`
- `ea_save_settings`
- `ea_start_login`
- `ea_sync_library`

## itch (6)

- `itch_get_settings`
- `itch_is_authenticated`
- `itch_logout`
- `itch_save_settings`
- `itch_start_login`
- `itch_sync_library`

## xbox (6)

- `xbox_get_settings`
- `xbox_is_authenticated`
- `xbox_logout`
- `xbox_save_settings`
- `xbox_start_login`
- `xbox_sync_library`
