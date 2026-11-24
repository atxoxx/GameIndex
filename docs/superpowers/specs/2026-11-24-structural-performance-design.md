# GameIndex structural performance pass

**Status:** Approved for implementation  
**Date:** 2026-11-24  
**Scope:** Electron + React renderer, main-process data access, artwork pipeline, startup, large-list responsiveness, and build composition.  
**Constraint:** Preserve current UI, public behavior, provider ordering, command shapes, and user data. No database migration or new runtime dependency is planned.

## 1. Goal

Make all pages startup quickly, remain responsive during navigation and input, and avoid main-process or renderer stalls on a normal 714-game library. The pass is structural rather than cosmetic: it changes how data is loaded, how state is subscribed to, how lists are mounted, and how artwork is decoded.

Success means:

- The shell does not wait for non-visual provider work.
- The library list is lightweight; full game detail is loaded once on demand.
- Common mutations do not rewrite unrelated database documents.
- Large lists mount only their visible window.
- High-frequency events do not rerender unrelated rows.
- Small artwork placements never decode multi-megabyte originals.
- Existing loading, retry, error, cache-eviction, and focus behavior remains intact.
- Typecheck, lint, the full test suite, production build, and bundle-size gate pass.

## 2. Baseline evidence

Collected before implementation on the current `main` build and a consistent snapshot of the user's normal profile:

| Evidence | Baseline |
| --- | --- |
| Library size | 714 games |
| First contentful paint | ~2,036 ms |
| Largest contentful paint | ~2,168 ms |
| Boot long tasks | 2 tasks / 112 ms total / 61 ms max |
| DOM nodes after boot | ~17,654 |
| JS heap after boot | ~58.3 MB used |
| Initial renderer JS graph | ~1.51 MB raw |
| Startup CSS | ~469 KB raw before active style pack |
| Main-process bundle | 2,026,905 bytes |
| `load_games_summary` | 3,159,385 bytes / ~57.6 ms |
| `news_snapshot` | 1,226,693 bytes / ~7.9 ms |
| Local logos | 468 files / ~312 MB |
| Local icons | 159 files / ~46 MB |

Repository checks before implementation:

- `npm run typecheck`: pass.
- `npm run lint`: pass.
- `npm run build`: pass.
- `node scripts/check-bundle.mjs`: pass; entry 9,392 B, largest locale 849,433 B, total 11,192,559 B.
- `npm test`: 3,006 passed, 1 skipped, one unrelated Newgrounds test timed out while a concurrent build was running. The isolated test passed (5/5).

## 3. Non-goals

- No visual redesign or copy rewrite.
- No database schema migration.
- No change to Electron window topology or provider order.
- No new runtime dependency.
- No weakening of sandboxing, security, error reporting, or update behavior.
- No broad formatting or unrelated refactoring.

## 4. Architecture

### 4.1 Boot critical path

The boot path is split into **critical** and **deferred** work.

Critical:

- Library-summary request is primed before `App` is parsed.
- Shell, theme, language, and landing route render.
- Window reveal still waits for library hydration and painted frames, with the existing fallback.

Deferred until after reveal, idle, or first consumer demand:

- Download-manager construction and queue/history hydration.
- Store authentication probes and launch auto-sync.
- Source/wishlist/setup/Big Screen preference hydration that is not visible at boot.
- Friends/Nostr boot.
- Non-visual mirrors and secondary settings reads.

Providers remain mounted in the same order so public hooks and dependency ordering do not change. Their expensive effects gain scheduling and cancellation rather than being removed.

Closed `SetupWizard` and `UpdateModal` are conditionally mounted. The existing lazy imports then provide their intended startup savings.

The native splash caches its accent color, uses squared-distance checks for particle links, and caps animation work while the main renderer is booting.

### 4.2 Library list/detail data flow

Introduce a lightweight list projection and an on-demand detail command.

- The list contains only fields required by grids, sidebar, filters, sorting, and launch summaries.
- `Game` remains the public renderer type; heavy fields may be absent until detail load.
- `load_game_detail(id)` returns the full record and merges it into the existing LRU detail cache.
- Concurrent callers share one in-flight promise per game ID.
- The selected game remains pinned against eviction.

Persistence invariants:

- Hydration never writes unloaded heavy fields back to storage.
- Dirty-field tracking compares against the last hydrated snapshot and emits only changed fields.
- User edits that intentionally clear a field emit an explicit tombstone/clear operation.
- Bulk changes use a batch command in one transaction.
- `patch_game` updates supplied scalar fields instead of read/decode/rewrite of every heavy column.
- Existing `extra_json` behavior and row-mapping tests remain authoritative.

If detail loading fails, the list remains usable and the detail surface offers retry. If a light-list read fails, the existing shell error path remains.

### 4.3 Main-process data access

Targeted, behavior-preserving changes:

- News snapshot query projects metadata only; article bodies are fetched by the existing reader command.
- Store watcher uses a narrow projection containing only the fields it inspects.
- Achievement cache supports one-game upsert and transactional batch upsert.
- Store cache supports targeted category/detail upserts; full codec save remains for import/full replacement.
- Source/mod single-row mutations use targeted statements where practical.
- HTTP feed/source downloads enforce byte caps while streaming.
- Legacy parking reads its completion marker and skips repeated filesystem sweeps.
- Event fan-out avoids serializing large payloads for windows that have no subscriber, while main-process listeners remain unconditional.

All existing command names, argument shapes, return shapes, event names, and error strings remain stable unless a new internal batch command is added.

### 4.4 Renderer state subscriptions

Hot contexts gain narrow state/action surfaces:

- Game data, per-game selectors, and actions are separated.
- Download live state, settings, and actions remain separately subscribable.
- Activity session/GPU/stats/action surfaces are split enough that library metadata patches do not invalidate unrelated consumers.
- Settings exposes narrow booleans such as animated-media enabled instead of forcing every card to read the entire settings object.
- Store sync publishes stable value identity unless a meaningful slice changes.

Existing wide hooks remain as compatibility wrappers over the narrow surfaces, so consumer migration can be incremental and behavior-preserving.

### 4.5 Lists and navigation

Visible-row windowing is applied to:

- Sidebar main game list, with keyboard navigation and alphabet scrubbing preserved.
- Storage installed-game table.
- Downloads queue/history and expanded torrent files.
- Achievement game/detail lists.
- Emulator ROM grid/table/Big Screen list.
- Wishlist grid.
- News rails and Big Screen feed.
- Large Big Screen system lists.

Heavy game/store tabs mount on first activation and then stay alive to preserve scroll/focus state. Desktop lazy-tab behavior remains the reference implementation.

Store search separates raw input from deferred query work, precomputes folded search fields, and shares query-level results between suggestions, grid, and command palette where filters do not change the result set.

Storage probes key off measured-path signatures. Activity caches key off statistics-relevant game fields. Download rows use stable/ref-backed actions and explicit row comparisons. Deals and News avoid resetting pagination or rebuilding static rails on countdown/scroll-only updates.

### 4.6 Artwork and media

- Logo/icon ingestion creates bounded derivatives for small UI use; originals remain available for editing/full-resolution viewing.
- Thumbnail selection parses URL pathname independently of query/hash and preserves cache-busting parameters.
- Generated thumbnails are either real WebP or honestly named PNG.
- Thumbnail invalidation uses source size/mtime or content hash.
- The active `store_artwork_file` handler delegates to one implementation with async I/O, size caps, and bounded worker processing.
- Screenshot/capture strips and walls use small derivatives; only the active viewer loads the original.
- Animated hero prefetch is gated by motion/visibility settings, removes the unused animated-grid prefetch, and cancels stale queued work.
- Sanitized rich-text images receive trusted `loading="lazy"` and `decoding="async"` attributes.

Worker failures fall back to bounded async processing on the main process. Corrupt or oversized artwork produces the existing user-facing error rather than hanging.

### 4.7 Build composition

- Detail-only CSS moves into detail route chunks.
- Unused Discover CSS is removed only after selector verification.
- Electron's no-op `ResizeHandles` is platform-gated out of the startup graph.
- Launch-only MO2 configuration loads dynamically.
- English dictionary namespace splitting is evaluated against actual key ownership. It is landed only if route packs can be loaded before rendering without missing keys; otherwise the dictionary remains intact and the startup win comes from the other changes.
- The bundle gate gains startup-composition checks for known eager-only mistakes.

## 5. Workstream ownership

| Workstream | Owns | Must not edit |
| --- | --- | --- |
| Data foundation | `electron/main/state/db`, data commands/features, HTTP caps, related tests | Renderer, artwork ingestion, shared surfaces |
| Renderer core | `GameContext`, persistence/detail hooks, hot context slices, related tests | Page/list components, boot shell |
| Boot shell | `main.tsx`, `AppProviders`, splash, boot-effect scheduling, related tests | Context internals owned by renderer core |
| Lists/navigation | Sidebar, large lists, heavy tabs, search controllers, related tests | Context internals, data layer |
| Artwork/media | Artwork backend, URL utilities, image components, media viewers, related tests | General DB codecs, boot shell |
| Build/i18n | CSS placement, platform gates, launch-only imports, dictionary analysis, bundle checks | Context behavior, data layer |

Shared files are edited by one owner per phase. The integrator resolves cross-workstream API changes before the next phase.

## 6. Failure handling

- Every deferred effect has a cancel path and a real trigger/fallback.
- Every new async boundary has an error path visible to the user or an existing owning surface.
- No lazy surface uses a bare `Suspense fallback={null}`.
- Virtualized lists preserve scroll position, focus restoration, selection, grouping semantics, and keyboard navigation.
- Targeted database writes preserve full-replacement/import paths.
- Artwork processing is bounded and cancellable.
- Light/detail loading never turns an absent field into an intentional clear.

## 7. Verification plan

User-selected verification is build and tests; runtime profiling is not required for acceptance. The baseline above remains context, not a gate.

| Claim | Primary evidence |
| --- | --- |
| Activity no longer changes hook order | Render test: no telemetry → telemetry arrives; range transitions |
| Light hydration cannot erase heavy fields | Persistence tests for unchanged, edited, cleared, and bulk-updated fields |
| Detail loads are coalesced and pinned | Concurrent request test; LRU selected-game residency test |
| Targeted writes preserve behavior | Temporary SQLite tests for news/achievement/store-cache/game patches |
| Boot work is deferred without losing triggers | Provider/scheduler tests; closed lazy modals do not import |
| Narrow contexts prevent unrelated renders | Focused render-count tests for cards, rows, and detail pages |
| Virtualization preserves behavior | Window/focus/selection/scroll tests for each converted list |
| Store search stays responsive and deduplicated | Deferred-query and shared-request tests |
| Artwork uses bounded derivatives | URL/query tests, ingestion size/format tests, viewer source tests |
| Shortcut ownership is unambiguous | Ctrl+K tests with global + Store handlers mounted |
| Build composition does not regress | Typecheck, lint, full Vitest, production build, bundle gate |

Final repository checks:

```text
npm run typecheck
npm run lint
npm test
npm run build
node scripts/check-bundle.mjs
```

## 8. Delivery phases and review gates

1. **Correctness and data foundations** — hook-order fix, field-level/batch persistence, projected reads, targeted writes, HTTP caps.
2. **Boot and renderer core** — deferred provider work, effective lazy modals, splash cost, light/detail flow, narrow contexts.
3. **Lists and interactions** — sidebar/list virtualization, heavy-tab activation, search deferral, cache-key and callback fixes.
4. **Artwork and build composition** — bounded derivatives, async ingestion, query-aware thumbnails, media decode windows, CSS/platform gates.
5. **Integration and final validation** — reconcile APIs, run full checks, independent review, update project knowledge.

Each phase ends with focused validation and an independent reviewer gate. A structure scan follows phases that change module boundaries or dependency direction.

## 9. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| Light-list persistence erases metadata | Explicit dirty fields, clear tombstones, exhaustive merge tests |
| Virtualization breaks keyboard/focus behavior | Preserve index-based navigation and scroll-into-view; focused tests |
| Context splitting changes render semantics | Compatibility wrappers and render-count tests |
| Artwork worker introduces stalls or failures | Bounded jobs, cancellation, fallback path, size caps |
| Dictionary splitting causes missing translations | Land only with proven namespace ownership and parity checks |
| Targeted SQL diverges from codec behavior | Keep codec full-save path; test import/replace and single-row mutations |
| Parallel edits conflict | One owner per shared file; phase gates before dependent work |

## 10. Completion criteria

- All planned phase gates are reconciled.
- No known P0 correctness defect remains in the audited paths.
- Full repository checks pass.
- Bundle gate passes without relaxing budgets.
- `knowledge.md` records new boot, persistence, artwork, and subscription invariants.
- The final summary states what changed, what was deliberately deferred, and any remaining risk.
