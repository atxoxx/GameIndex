# Commands without a real handler (runtime stubs)

The backend registers a real handler for each implemented command and then
installs a rejecting stub for every `COMMAND_CATALOG` name that no handler
claimed (`electron/main/commands/index.ts`, `registerStubCommands`). The live
list is `getStubbedCommandNames()`; in a smoke run set `GI_SMOKE_DUMP=1` to
write it to `%TEMP%\gameindex-stubs.txt`. This file is a snapshot of that
same set, generated from the registrars by
`node scripts/generate-command-catalog.mjs --write`. Refresh it after adding
or removing command handlers.

**574 catalog names - 604 registered handlers (including 30 outside the catalog) = 0 stubs.**

> A stub rejects the call with
> `[gameindex] "<name>" is not implemented in the Electron build yet`.
> A name here means the renderer calls it but no backend feature owns it yet.
