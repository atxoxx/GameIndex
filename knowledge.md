# Project knowledge

> **Current native layer: Electron.** The Tauri/Rust backend was removed in the
> 2.5.0 port. This document describes the app as it exists on `main` today:
> `electron/main` (main process + command registry), `electron/preload`
> (`window.__giBridge`), and `src/shims` (the `@tauri-apps/*` compatibility
> layer the React renderer still calls). Everything after
> [Historical: Tauri/Rust reference](#historical-taurirus-reference-behavioral-parity-only)
> is preserved background, not a description of the running app.
>
> For the command-level status of the port, see
> [`electron/main/commands/PORTING.md`](./electron/main/commands/PORTING.md).
> For the shared backend rulebook, see
> [`electron/main/ARCHITECTURE.md`](./electron/main/ARCHITECTURE.md).

## Quickstart

| Task | Command |
| --- | --- |
| Install | `npm install` (Electron downloads its binary lazily on first use) |
| Develop the desktop app | `npm run dev:electron` — electron-vite dev server, window at `localhost:1420` |
| Develop UI only | `npm run dev` — renderer/Vite without the Electron shell; native APIs are shimmed/stubbed |
| Build bundles | `npm run build` → `out/main`, `out/preload`, `out/renderer` |
| Package installers | `npm run dist:win` / `npm run dist:linux` (uses electron-builder) |
| Typecheck | `npm run typecheck` (strict, covers `src/` and `electron/`) |
| Tests | `npm test` (Vitest), `npm run test:watch` |
| Lint | `npm run lint` (ESLint, `--max-warnings 0`), `npm run lint:plugins` |
| i18n parity | `npm run audit:i18n` |
| Command catalogs | `node scripts/generate-command-catalog.mjs --write` (see below) |

Baked API keys are read from `.env` at build time by `electron.vite.config.ts`
and exposed to the main bundle as `__GI_BAKED_ENV__`; `process.env` wins in CI.
Missing keys never crash the app — the affected command fails with a message
naming the variable.

## Architecture

### Three processes, one bridge

```
renderer (React, src/)          preload (isolated world)         main (Node, Electron)
  invoke("cmd", args)  ──▶  window.__giBridge.invoke  ──▶  gi:invoke  ──▶  commands registry
  listen("event", fn)  ◀──  gi:event fan-out            ◀──  emit(...)  ◀──  backend features
```

- **`src/` is the React 19 renderer.** It still imports `@tauri-apps/api/core`,
  `@tauri-apps/api/event`, `@tauri-apps/api/window`, etc. Those imports are
  rewritten by `tauriShimAliases` from `src/shims/alias.ts` in both
  `electron.vite.config.ts` and `vite.config.ts`. The shims call the bridge; the
  renderer must never import Electron directly.
- **`electron/preload/index.ts` is the only privileged surface exposed to the
  renderer.** It publishes `window.__giBridge` via `contextBridge` with:
  `invoke`, `listen`, `emit`, `windowOp`, `dialog`, `shell`, `webviewOp`,
  `onDragDrop`, `writeClipboardText`, `isElectron`, `windowInfo`. It also
  publishes inert `__TAURI__` / `__TAURI_INTERNALS__` markers so existing
  `"__TAURI__" in window` feature gates stay truthful. Errors are stripped of
  Electron's `Error invoking remote method …` wrapper before they reach the UI.
- **`electron/main/ipc.ts` is the single router.** One `gi:invoke` channel
  carries every backend command into a flat `name → CommandHandler` map
  (`registerCommand` / `registerCommands`, hashbang `__*` probes included).
  Events flow back over `gi:event` with a single preload listener fanned out to
  renderer subscriptions, avoiding Node's MaxListeners warning. Window verbs,
  dialogs, shell operations, webview operations, clipboard and drag/drop paths
  are separate `gi:*` channels handled in the same file / `surfaces/`.

### `src/shims/`

`bridge.ts` resolves `window.__giBridge` and the runtime checks; `tauri-core.ts`
implements `invoke`, `convertFileSrc` (→ the privileged `giasset://` protocol)
and a `Channel<T>` that mirrors Tauri's progress channel via `__gi_channel:<id>`
events. The remaining `tauri-*.ts` files map dialogs, window verbs, DPI,
events, opener, process, updater and webviews onto bridge calls. `@tauri-apps/*`
imports in new code are fine **only** if they go through these shims; they are
the renderer's stable API even though the native side is Electron.

### Command registry and stubs

`commands/index.ts` is the wiring point: it imports every registrar (settings,
library, launch, stores, metadata, downloads, saves engine, backup, capture,
plugins, friends, ports, webgames, updater, …), registers their handlers with
`override: true`, then calls `registerStubCommands()`. The stub layer walks
`COMMAND_CATALOG` and installs a rejecting handler for names no real handler
claimed, so a feature can be ported incrementally without editing the catalog.

- `electron/main/commands/commandCatalog.ts` — **authoritative** name list.
- `electron/main/commands/COMMANDS.txt` — plain-text mirror for grepping.
- `electron/main/commands/STUBS_BY_AREA.md` — regenerated snapshot of names
  still answered by the rejecting stub, grouped by command prefix.
- `scripts/generate-command-catalog.mjs` — regenerates the two mirrors by
  scanning the real registrar records; `--write` writes files, no flags prints a
  report. Run it after adding or removing handlers.
- The live list is `getStubbedCommandNames()`; the smoke harness prints counts
  and, with `GI_SMOKE_DUMP=1`, writes them to `%TEMP%\gameindex-stubs.txt`.

Today 529 of 553 catalog names have real handlers. The 24 stubs are the
Battle.net / EA / Xbox / itch auth+settings+sync families — see
`STUBS_BY_AREA.md`. A few internal/legacy helpers are registered outside the
catalog (`__capture_capabilities`, `__store_scan_report`, `cache_webgame_cover`,
`close_itch_player`, `fetch_itch_game_detail`, `fetch_itch_games`,
`fetch_itch_owned_games`, `load_games`, `open_itch_player`, `open_path`,
`open_url`, `resolve_itch_download`, `save_games`, `saves_cancel_operation`);
they work at runtime and the generator reports them instead of adding them
automatically.

### Boot order

`electron/main/index.ts` registers the asset scheme and smoke harness **before**
`app.whenReady()`, then on readiness: install the asset protocol, register IPC
handlers, attach internal probes, create surfaces, call
`registerCommandHandlers()`, boot surfaces (splash + main window), and start
Discord presence. Order matters: asset privileges must precede `ready`, and
real handlers must be registered before the stub layer. A single-instance lock
reveals the existing main window on a second launch.

### Surfaces

`electron/main/surfaces/` owns every window and the tray; command handlers
consume `getSurfaces()` rather than creating windows themselves.

- `mainWindow.ts` / `splash.ts` — main window and boot splash, with a failsafe
  so a splash that fails to load never strands the user.
- `launchSplash.ts` — always-on-top frameless launch splash, with its own
  `update_launch_splash_status` command; opened before `launch_game`.
- `detailWindow.ts` — one reusable game-detail popout (`?window=detail`).
- `overlay.ts` + `overlaySettings.ts` / `overlayMetrics.ts` — transparent
  in-game HUD (`?window=overlay`), default **off**; `Shift+F1` toggles it.
- `webviews.ts` / `webviewScripts.ts` — embedded `WebContentsView` previews for
  Web Links, maps and news, with content-filter/consent init scripts.
- `tray.ts` — tray menu with live status; close-to-tray / restore-on-exit are
  launcher settings.
- `authWindow.ts` — login popups with a cleaned Chrome user-agent (Cloudflare
  Turnstile rejects Electron's default token).

### Renderer boot ordering

The splash reveal waits on `load_games_summary`, so that read must stay at the
head of a launch's IPC queue. `main.tsx` primes it through
`src/context/game/librarySummaryBoot.ts` **before** dynamically importing
`./App`; `usePersistence` then awaits that primed promise and falls back to a
plain `invoke` in windows that never prime (overlay, detail popout, tests).
The main process serves every command on one thread with synchronous SQLite
reads, so a provider that issues its own mount-effect IPC queues behind
whatever was primed first — do not add new boot-path reads ahead of the prime.

Work no first frame needs is deferred through `deferToIdle` (news snapshot,
saves summary, achievement links, friends/nostr boot, artwork thumbnail
backfill, theme/accent mirrors). Every deferred read keeps a real trigger
(first consumer or mount), a cancel path, and a fallback so it cannot hang.
Durable mirrors of user choices must write immediately after the change; only
the initial boot mirror may be deferred.

### Performance pass invariants

These are the load-bearing rules from the 2026-11-24 structural pass:

- **Library data:** `load_games_summary` is the only boot critical path.
  `load_game_detail` is on demand, coalesced per id, and pinned in the LRU while
  selected. Hydration and partial patches must never write absent heavy fields
  back as clears; scalar edits use `patch_game`, row batches use
  `patch_games_batch`, and full-record upserts stay on the import/sync paths.
  `news_snapshot` is metadata-only; article bodies load through the reader
  command and should not be assumed present on grid rows.
- **Steam removal tombstones:** removing a Steam entry (watcher/sync
  uninstall detection, Storage uninstall, manual delete) snapshots the row
  to `gamelib.removed_steam_games_v1` (`utils/removedSteamGames.ts`) and
  keeps its notes. The sync apply pass skips tombstoned appids while the
  game is off disk, and on reinstall restores the snapshot under its
  original id merged with fresh Steam fields — so tags, collection,
  shelves, sessions and notes survive an uninstall/reinstall cycle instead
  of the game resurrecting as a new row every launch.
- **Subscriptions:** prefer `useGameById`, `useSelectedGameId`,
  `useGameActions`, `useLibraryCounts`, `useLibraryTitleIndex`, `useRunningIds`,
  and the split Download/Activity/Achievement/Settings hooks. The wide
  `useGames()` compatibility surface remains for genuinely library-wide work,
  not for cards, rows, or detail rails.
- **Lists:** large variable-height/keyed surfaces use
  `useVirtualCollection` (or the shared `VirtualGridRows` adapter). `getItemKey`
  and function `estimateHeight` callbacks must be referentially stable.
  `useWindowedRows` remains only for pre-existing uniform-row grids. Converted
  lists must preserve selection, expansion, original indexes, focus/scroll
  restoration, and `resetKey` semantics.
- **Detail surfaces:** heavy tabs mount on first activation and then stay alive
  where implemented; secondary rail cards use `DeferredMount`. Store/Game detail
  routes must not subscribe to the whole library when the title index plus a
  per-id lookup suffices.
- **Artwork:** `store_artwork_file` has one registrar. Derivative naming and
  support live in `src/utils/artworkDerivatives.ts`; backend derivatives are
  honest PNG/GIF/WebP with source size/mtime stamps. `_thumb.*` is cache, not
  user artwork. Capture derivatives live under `cache/capture-thumbs` and only
  accept validated capture roots. Artwork and capture decode work share one
  bounded image queue; Windows/macOS use target-size decode before any full
  decode.
- **Startup composition:** non-visual providers wait for reveal/idle, with the
  fixed 6.5 s fallback independent of the post-reveal idle timeout. Closed
  modals are not mounted. Detail CSS loads with its route/component, the
  Electron no-op resize handles and MO2 launch helpers are lazy, and
  `scripts/check-bundle.mjs` enforces startup HTML, on-demand chunk existence,
  and byte budgets.
- **i18n:** English remains the eager fallback dictionary; only the docs packs
  are split. Do not namespace-split English without a proven pre-render loader
  and parity coverage.

### Freeze and hang guards

- **Main process**: `dispatchCommand` times the handler's synchronous segment
  and logs `[perf] "cmd" took …` above 50 ms (dev, or `GAMEINDEX_PERF=1` in a
  packaged build). Bulk fs/CPU loops must yield (`lib/concurrency.ts`
  `yieldToEventLoop`) and bursts go through `createBoundedQueue` /
  `mapWithConcurrency`; never add a synchronous walk or image decode to a
  command without one. Async waiting is not counted, because it does not block
  the thread.
- **Main-window recovery**: `surfaces/rendererRecovery.ts` reloads the renderer
  after a 3 s unresponsive grace or a crash (non-`clean-exit`), at most two
  attempts per 5 minutes. Only quitting blocks recovery — downloads and tracked
  sessions live in main and rehydrate on reload.
- **Renderer**: every user-facing lazy surface goes through `AsyncSurface`, not
  a bare `Suspense fallback={null}`. It shows the normal fallback, then a
  retry/reload panel at the cap (8 s dialogs, 10 s tabs, 12 s pages), contains
  chunk-load errors, and takes `active={false}` for a mounted-but-closed surface
  so a background prefetch failure cannot raise an overlay. `PerfGuard`
  observes Chromium long tasks (no polling, one breadcrumb/hint per minute) and
  never wraps or re-renders the tree.
- **Game details first open**: keep the hero/about/facts synchronous, but mount
  secondary cards with the `GamePageDeferredMount` wrapper (`rootMargin` 96px,
  idle timeout 5s). These cards can each start IPC/network work; do not restore
  the broad 400px/1.5s `DeferredMount` defaults on this route. The full
  `get_game_detail` read, page-triggered metadata/HLTB enrichment and Steam
  About/trailer bundle are also delayed at least 4–6s and then scheduled for
  idle; the library summary remains enough for the first paint.
- **Launch splash**: render it inline in the main window whenever that window
  stays visible for the launch (`minimize_on_launch` off). Booting a second
  renderer for the splash on every Play click re-parsed the locale, theme and
  font bundles while the game was starting, so the card's animation kept
  running but its DOM and buttons stalled. The standalone always-on-top window
  is reserved for minimize-on-launch (the main window would hide and take the
  inline card with it); `MINIMIZE_ON_LAUNCH_KEY` mirrors that backend setting
  synchronously for the click path, and `WindowReveal` warms the inline splash
  chunk after the shell is up.
- **High-frequency streams**: commit through `src/utils/coalesce.ts`
  (≤1 commit per frame, newest value wins, optional hidden-window deferral).
  Download consumers should take `useDownloadLive` / `useDownloadSettings` /
  `useDownloadActions` / `useActiveDownloadCount` instead of the merged
  `useDownloads()`. Timers that only feed UI use `useVisibleInterval` or
  `useDeferredVisibleInterval`.
- **Nostr/friends crypto**: verifying relay events, NIP-44 decrypting them and
  building a snapshot/presence event per friend are secp256k1-heavy and run on
  the renderer main thread. `FriendsSyncEngine` drains inbound events in bounded
  slices and yields (`src/utils/yieldToEventLoop.ts`) between publish slices, so
  a library change or a relay backlog cannot freeze a page. Do not fan out
  `buildStateEvent`/`buildPresenceEvent` or verify a catch-up batch in one task.
- Memoised long-list rows may ignore callback identity only when the callbacks
  read mutable state through refs or use functional updates. State-reading
  handlers must be stabilised at the source, or included in the comparator.
- **Game detail residency**: the in-memory detail cache is LRU
  (`DETAIL_CACHE_MAX`) and eviction strips `screenshots`, `videos`, `releases`,
  reviews and similar games. It must never evict the game currently on screen
  (`selectedGameId`, set/cleared by the game page), or the media section
  unmounts while the page is open. Enrichment patches must drop `undefined`
  keys instead of spreading them over the live record, and library-wide
  metadata enrichment must **not** run on hydration: it re-searched rows that
  were already enriched and its per-game detail loads pushed the open page out
  of the cache. Enrich on add/import, on opening a game page, or from the
  Library health action.
- **Shared library projection:** `LibraryFilterProvider` owns one deferred
  filter/facet derivation for Sidebar, Library, and Big Screen.
  `useLibraryFilters` keeps consumer-specific sorting and a local fallback for
  callers with a different source array; do not add another full-library facet
  scan to a page or shell component.
- **Home projections:** hero stats/deck/collage and the Home top-N rails come
  from one deferred snapshot (`useHomeLibraryProjections`). Preserve stable
  array identity when the selected games and order are unchanged; do not sort
  the full library independently inside each Home widget.
- **Narrow shell/detail reads:** `loadGameDetail` lives on the stable
  `GameActions` surface, and TopNav reads `useNavbarSettings` instead of the
  complete settings object.
- **Navigation intent:** `RoutePreloadBridge` delegates hover/focus/press
  warming for HashRouter links and `data-*-route` targets. Dynamic detail routes
  resolve to their own chunk key in `routePreload.ts`; keep preloads deduped by
  chunk and retryable after failure.
- **Paint/lifecycle guards:** `perf.css` uses root specificity so lazy UI-style
  packs cannot re-enable large-surface backdrop blur. Hidden detail windows use
  soft purge only, full HTTP purge skips sessions shared with a visible window,
  and resolver/auth/preview listeners must be removed when their surface closes.
- **Cold boot:** Discord presence starts only after `getSurfaces().boot()`. Its
  opt-in read would otherwise bootstrap the `kv` SQLite domain (legacy JSON
  parking + import) before any splash or window existed, making a first launch
  look dead. Do not move it ahead of surface creation.
- **First-click prewarm:** the first game open of a cold session must not pay
  first-touch costs. `routePreload` idle-warms `/game-detail` (high tier) and
  `/store-detail` (secondary); main's `scheduleStoragePrewarm`
  (`electron/main/index.ts`) bootstraps the game-page domains (`game_notes`,
  `saves`, `clips`, `sessions`, `achievements`, `shelves`, `wishlist`) one per
  timer tick after the shell is visible and warms the achievements/extras
  cache parses; `saves_list_backups` reconciles async with event-loop yields
  (`reconcileLegacySnapshotsAsync`); the scoped gallery loads its cache
  chunked (`loadScreenshotCacheChunked`) and delayed past mount in scoped
  mode. The hero update check (`useGameUpdateCheck`) is cache-only on
  detail pages (`{ auto: false }`) and live-checks only via the explicit
  "Check for updates" refresh: its `search_downloads` +
  `detect_game_version` commands do sync-heavy main work (plugin/source
  codec loads, catalogue-wide scoring in `searchSourcesAsync`, which yields
  between slices) and froze the window when fired on game-page open. Heavy
  dialog chunks (DownloadModal ~161 KB JS + 128 KB CSS, EditGameModal
  ~186 KB JS) are intent-only prefetches - never idle-warm them on boot or
  from a detail page. Keep new first-touch work on those paths, not on
  mount/click.
- **Game-page hot reads:** a game-scoped `useGallery` skips the library-wide
  id/name maps (the Profile gallery is the only consumer of `album.game`), and
  the hero friends strip reads friends/sessions through the raw-value memos in
  `friendsStorage` so mounting a game page does not re-parse those documents.
- **Download engine reliability:** `fail()` stops the engine torrent and never
  clobbers a manual pause; remove/updateDirectUrl await the aborted worker
  before touching files. Scheduler-pause intent persists as
  `record.automationPaused` (manual pause/resume clears it) so automation-
  paused downloads resume after restart through cap/window checks, and
  bootstrap routes resumes through `requestStart`. Debrid records persist
  `debridProvider` so a restarted transfer queries the right service.
  Transient failures (network/429/5xx/stall) retry via `withTransientRetry`
  (2s/5s/15s abortable backoff) around direct streaming and debrid
  resolve/stream; torrent stalls get one tracker re-announce at 30s then
  error at 60s, metadata times out at 60s, debrid polls declare stall after
  5 min unchanged. `autoExtract` extracts .zip payloads on finish
  (`runAutoExtract`, lazily importing `emulators/install`).

### State and storage

Core domains are SQLite via `better-sqlite3`, one `<domain>.db` per domain under
`<userData>/db/` (`games.db`, `sessions.db`, `game_notes.db`, `shelves.db`,
`wishlist.db`, `saves.db`, `sources.db`, `news.db`, `plugins.db`, `mods.db`,
`compatibility.db`, `kv.db`, …). `state/sqliteStore.ts` exposes the same
synchronous `JsonStore<T>` contract the old JSON stores had, so commands keep
their document-shaped arguments and returns.

- `state/libraryStore.ts`, `sessionsStore.ts` — domain helpers; use these,
  never open a database from a feature.
- `state/appSettings.ts` — `app-settings.json`, read synchronously during boot
  before `app.whenReady()`.
- Hidden library entries are a nullable `games.hidden` column (games migration
  v3), written through the normal `updateGame`/`patch_games_batch` path.
  `LibraryFilters.showHidden` (persisted) mixes them back into normal views;
  `LibraryFilters.hiddenOnly` is the transient dedicated Hidden view (never
  restored from localStorage). `filterGames` must keep dropping hidden rows
  even when no facet is active — its no-filter fast path checks for hidden rows
  explicitly.
- Cache housekeeping lives in `features/cleanup/`: `scan_app_cleanup` previews
  (`features/cleanup/index.ts`) and `run_app_cleanup` deletes expired metadata
  per-key files, aged `store_cache`/`store_detail` rows, old non-bookmarked
  news, achievement payloads for games no longer in the library, and artwork
  orphans unreferenced for the retention window (`features/cleanup/artworkGrace.ts`
  records first-seen timestamps so a just-removed game keeps its custom art for
  the full window). Settings live in the shared
   `app-settings` document (`cleanup_retention_days`, `cleanup_auto`,
  `cleanup_last_run`); `features/cleanup/scheduler.ts` runs after boot and
  hourly checks for a 24h-old last run. Settings → Diagnostics exposes the
  preview/confirm UI. Live thumbnail pruning is deliberately excluded because
  the renderer's boot backfill regenerates every missing derivative. Do not run
  SQLite `VACUUM` in the automatic sweep: it is synchronous on the main process
  and can stall app navigation. Compaction is reserved for a user-confirmed
  manual cleanup.
- `state/jsonStore.ts` — atomic JSON documents for feature-local caches.
- `state/legacyJson.ts` — parks legacy `<userData>/*.json` files under
  `json-backup-<timestamp>/` on first access; they are **not** re-imported.
- [`state/STORAGE.md`](./electron/main/state/STORAGE.md) — the authoritative
  legacy-file → database → storage map and the "why not a table" notes.

Secrets (store tokens, Steam session, Nostr key, debrid keys) go through
Electron `safeStorage` (DPAPI/Keychain/OS keyring) via `lib/secureDocument.ts`
and `lib/secrets.ts`. A Linux session without a keyring degrades to a basic
fallback, so protect the app data directory there.

### Features and helpers

`electron/main/features/<area>/` holds the real implementations behind the thin
command registrars in `commands/<area>.ts`: `launch`, `stores`, `metadata`,
`speedrun`, `downloads`, `savesEngine`, `backup`, `capture`, `compatibility`,
`achievements`, `friends`, `mods`, `emulators`, `plugins`, `ports`, `webgames`,
`vrMods`, `telemetry`, `hardware`, `extras`, `discord`, `updater`, `diagnostics`.
`electron/main/lib/` has shared HTTP with cookie jars (`http.ts`), build-time
and `.env` secrets (`secrets.ts`), path helpers (`paths.ts`), autostart,
asset URLs, KWin integration and memory purge helpers.

- `features/speedrun/` uses the keyless public speedrun.com API. Requests are
  paced at ~650 ms (100/min limit) and results live in the metadata cache's
  `speedrun` namespace: auto-match 7 days, game bundle 24 hours, records and
  history 6 hours, personal bests/search 1 hour. A manual `Game.speedrunGameId`
  always wins over automatic title/year matching.
- `features/pcgamingwiki/` backs the `pcgamingwiki` detail tab on Library and
  Store pages. PCGamingWiki's arbitrary Cargo queries are permission-denied, so
  the client resolves Steam AppIDs via `action=idlookup` (falling back to
  `action=opensearch` by title), fetches the page wikitext with
  `action=parse`, and parses the standard templates into
  `src/types/pcgamingwiki.ts`. Normalized records live in the metadata cache's
  `pcgamingwiki` namespace for 7 days; the renderer lazy-loads the tab and
  forces a refresh by deleting only its cache key. Paths are copyable and open
  locally only when the current OS can resolve their placeholder-free path.

### Build and packaging

`electron.vite.config.ts` produces three bundles: main (`out/main/index.cjs`,
CJS so `__dirname` works), preload (`out/preload/index.cjs`, isolated world)
and renderer (`out/renderer/index.html`). `vite.config.ts` / `vite.shared.ts`
drive the UI-only dev server; `vitest.config.ts`, `tsconfig*.json` and
`eslint.config.js` are shared. `electron-builder.yml` defines the Windows
NSIS/portable and Linux AppImage/deb targets; macOS is configured but not built
in CI. `scripts/check-electron-artifacts.mjs` validates packaged output.

## Conventions

- **Adding a command:** put a handler in a `Record<string, CommandHandler>` in
  your own registrar under `commands/`, export a `registerXCommands()` that
  calls `registerCommands(..., { override: true })`, call it from
  `commands/index.ts` before the stub layer, then regenerate the catalogs. Match
  the renderer's exact argument/return shapes (grep the command name in `src/`).
- **Events:** emit with `emit(name, payload)` from `ipc.ts`; only use names the
  renderer already listens for. Throttle progress events (≤ 10/s).
- **Errors:** throw `new Error("<what failed> — <what the user can do>")`; the
  renderer shows the message, so no stack traces and no silent `null` on real
  failure. Empty first-run state may legitimately return `[]` / `null`.
- **Never block the main thread:** async fs for big trees and yield points in
  loops; long operations must be cancellable.
- **Routing:** React Router `HashRouter` (required — the packaged renderer is
  `file://`). Declare routes in `src/routes/routePairs.tsx` (the route pair
  table), with the section model in `src/bigscreen/sections.tsx` and the
  `ShellSwitch` in `src/bigscreen/routes.ts`, not by hand in `App.tsx`.
- **Theming:** CSS custom properties only (`var(--…)`), base palette in
  `styles/theme.css`, alternate palettes in `styles/themes.css`, accent family
  `--accent*`. Never hardcode hex/rgb.
- **Components:** one component per file under `src/components/<area>/`,
  co-located styles under `src/styles/`, prefer classes over CSS modules.
- **Layout Studio widgets:** a detail-rail card is registered in
  `src/context/interfaceLayout.ts` (`PageWidgetKey`, `PAGE_WIDGET_KEYS`,
  `WIDGET_CLASS` `ui-item-<key>`, `WIDGET_LABEL_KEY`, the page's `items` order),
  plus `WIDGET_ICON` in `layoutStudio/widgetIcons.ts` and its rail group in
  `components/game/detailRailGroups.ts`. Saved layouts gain a newly added key
  through `NEW_PAGE_WIDGET_ANCHORS`; `gameSpeedrun` is a `PageWidgetKey` and the
  matching `speedrun` is a `DetailSectionKey`, anchored after `gameTimeToBeat`.
- **Icons:** `lucide-react`, imported selectively.
- **Tests:** add a happy-path and an error-path test for new behavior.
- **Do not commit** `.env` files, API keys, personal screenshots or local
  plugin archives.

## Repo layout cheat-sheet

```text
src/                        React renderer
  pages/                    One folder or module per route (Library, Game, Store, ...)
  components/<area>/        Feature-scoped UI (game, store, deals, mods, bigscreen, ...)
  context/                  Shared providers (games, theme, language, density, setup, ...)
  hooks/  state/  utils/    Reusable renderer logic and typed state
  styles/                   Design tokens, themes and page styles
  i18n/                     Six locale dictionaries and the docs translations
  bigscreen/                Big Screen routes, presets and layout registry
  shims/                    @tauri-apps/* aliases that call the Electron bridge
electron/
  main/
    index.ts                App lifecycle and boot order
    ipc.ts                  The single invoke router, events and window verbs
    commands/               One registrar per feature area + the three catalogs
    features/<area>/        Backend implementations (library, stores, mods, ...)
    state/                  Settings documents and the SQLite domain layer
    surfaces/               Windows, tray, overlay, splash and embedded webviews
    lib/                    HTTP, secrets, paths, autostart and asset helpers
  preload/index.ts          window.__giBridge contextBridge contract
build/                      App icons and tray image used by the packager
docs/                       User and contributor guides
plans/                      Design and implementation plans
scripts/                    Build, audit, packaging and verification scripts
```

This mirrors the "Project layout" and "Tech stack" tables in `README.md`; keep
all three in sync when folders are added.

---

## Historical: Tauri/Rust reference (behavioral parity only)

> **Not the current app.** `src-tauri/` and `Cargo.toml` no longer exist in the
> working tree. The material below is kept because it documents *behavior* the
> Electron handlers were ported from and the failure modes they must not
> regress. The old sources are still readable from git history:
>
> ```powershell
> git show HEAD:src-tauri/src/launcher.rs
> git show HEAD:src-tauri/src/db/schema_games.sql
> git ls-tree -r --name-only HEAD src-tauri/src
> ```

### The old command model

The Rust backend exposed a flat `generate_handler!` list in `src-tauri/src/lib.rs`,
split into domain modules (`games.rs`, `launcher.rs`, `media.rs`, `store.rs`,
`sessions.rs`, `emulation.rs`, `system.rs`, `webview.rs`, `friends.rs`) plus
subsystems for `game_scraper`, `game_watcher`, `downloads/`, `achievements`,
`mods/`, `plugins/`, `saves/`, `backup.rs`, `crashlog.rs`, `compatibility/`,
`overlay.rs` and `capture/`. Commands round-tripped JSON via `serde_json`, with
`#[serde(rename_all = "camelCase")]` and `#[serde(default)]` on optional fields.
That flat name → function table is exactly what `ipc.ts` recreates, so the
renderer's `invoke()` call sites did not change.

### Storage model it replaced

One `gamelib.db` was split into per-domain SQLite files with their own pools and
WAL (`db/pool.rs`); `DOMAIN_SCHEMAS` in `db/schema.rs` held ordered `("vN", ddl)`
migrations, and `split_migrate.rs` parked the old database. New migrations were
appended, never renumbered. Secrets used the OS `keyring` — with GOG tokens kept
in `kv_store` because the Windows keyring backend silently failed on service
names containing `/`. `db/artwork.rs` stored artwork on disk (`artwork/<id>/`)
behind an `asset:` protocol, not inline base64.

### Behavioral contracts worth preserving

- **Launch flow:** `GameContext.launch()` → `launch_game`; optional pre-launch
  script, spawn (Windows `ShellExecuteExW` with `runas` fallback), watcher
  registration, telemetry keyed to PID/GPU, and a 5 s process poll that writes
  one `sessions` row on exit. `launch_game` and `force_close_game` had to be
  `async` (thread pool, never the UI thread) or one slow game froze the app.
  `open_launch_splash` had to stay async too: creating a window from a sync IPC
  handler deadlocked WebView2 on Windows (wry#583).
- **Minimize-on-launch:** `launch_game` hides the main window and every failure
  path restores it (failed launch, 45 s pending-session watchdog, splash
  dismissal, `game-failed` heal, last-session exit). Restore paths were never
  gated on `restore_on_exit_enabled`.
- **Per-store auth:** Steam used a pasted Web API key + SteamID64 (no OpenID);
  GOG OAuth2 WebView login with tokens in `kv`; Epic refresh tokens; Humble
  WebView login + purchases; Rockstar/Uplay local registry + client scans; the
  beta Battle.net/EA/Xbox/itch connectors shared a WebView cookie snapshot.
- **Downloads:** a concurrent manager over direct HTTP, debrid, torrent
  (`librqbit 9`, `default-tls`, no `http-api`) and browser-resolver paths, with
  a persisted scheduler and durable history. Three rules that must not regress:
  never read cookies from a webview event handler (deadlocks on Windows), only
  capture a real transfer (never a landing page), and treat a navigation
  carrying `cf-turnstile-response` as the download (cancel before it burns the
  one-use token). Engine reliability invariants: `fail()` stops the engine
  torrent (no zombie swarms behind error rows) and never clobbers a manual
  pause; `remove`/`updateDirectUrl` await the aborted worker before touching
  files; scheduler-pause intent persists as `automationPaused` on the record
  (cleared by any manual pause/resume) so it survives restart, and bootstrap
  resumes through `requestStart` (cap/window apply) instead of bypassing them;
  `debridProvider` persists per record. Transient retries share
  `withTransientRetry` (network/429/5xx only, 2s/5s/15s abortable backoff);
  torrent metadata times out at 60 s, stalls re-announce once then error,
  debrid transfers fail after 5 min without progress; `autoExtract` actually
  extracts `.zip` files on finish.
- **Search ranking ownership:** display ranking is renderer-owned
  (`recommendationScore` in the download modal, the only place reliability
  history exists); backend `rankScore` is just `matchScore` with a
  deterministic seeds→date→title tiebreak, and the modal's `publish` no
  longer re-sorts or partitions sources before plugins. Dedupe identity is
  version/region/group-aware in all three layers (runtime, backend
  `identityKeys`, renderer `mergeDuplicateResults`, which also extracts
  btih from magnets). The release-year adjustment lives only in backend
  `matchScore` (plugins and cached sources alike). Plugin search errors are
  per-call (`searchPluginDetailed` returns `{rows, error}`), never read back
  from shared registry `lastError`. The "nothing configured" notice carries
  a `notice` field and routes to the no-sources empty state.
- **Plugins:** QuickJS sandbox, 64 MB memory cap, ~20M instruction budget,
  20 s timeout, scheme-checked HTTP helpers, per-search cookie jars; raw results
  cached 15 min. A plugin can stall only its own thread until the timeout.
- **Save backups:** opt-in, `.gisave` deflated zip snapshots, detection from a
  curated registry + name heuristics + Steam Cloud + emulator folders +
  PCGamingWiki (cached a week), auto-backup on game exit, retention pruning.
- **Backups:** NDJSON v2 `.gibak` archives (magic `gameindex-raw-backup`) with
  `replace`/`merge` restore modes and progress events; `.gibak` files are not
  encrypted.
- **Overlay/capture:** default-off HUD, global `Shift+F1` toggle, record/replay
  hotkeys (`Shift+F2`/`Shift+F3`, replay saves when armed and arms otherwise),
  ffmpeg video on Windows only with a resumable in-app installer/picker/layered
  discovery, hardware encoder selection (NVENC/AMF/QSV, x264 fallback), Windows
  loopback system audio via a hidden renderer (no Stereo Mix), a 512/128 MB disk
  guard, clip registration/trim/thumbnails, tray REC status and auto-arming the
  replay buffer on game start. HUD exclusion uses `setContentProtection`
  (WDA_EXCLUDEFROMCAPTURE) and a native `koffi` Z-order guard
  (`lib/winStacking.ts`) that re-raises a stolen topmost HUD, follows the game's
  monitor and warns once when a fullscreen game keeps winning; `run_on_main_thread`
  was re-entrant on the main thread, so listeners that ran while the watcher
  mutex was held had to `spawn` instead of deadlocking. Overlay settings were one
  blob with two writers (tab + HUD), broadcast to every window.
- **Linux compatibility:** `[gamescope args --] [gamemoderun] [mangohud]
  [umu-run | runner run] <exe>` with env flags for DXVK/VKD3D, sync, Wayland,
  WoW64, GPU pinning and anti-cheat runtimes; gated in the UI by
  `showFullLinuxUi`.
- **Performance tuning:** rayon-parallel filesystem walks, coalesced download
  state writes (3 s), bounded caches (1000 entries), idle poll intervals
  (watcher 60 s, ROM folders 300 s, achievements 60 s active / 300 s idle).

These notes are a reference for matching return shapes and error strings, not a
spec for new work. Current implementation lives in `electron/main/features/*`
and the user-facing guides under `docs/`.
