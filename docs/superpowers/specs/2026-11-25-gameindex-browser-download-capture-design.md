# GameIndex Browser Download Capture

**Date:** 2026-11-25  
**Status:** Design approved in chat; pending written-spec review  
**Scope:** Extend the existing GameIndex Browser resolver so it can discover, stage, and explicitly import real browser downloads into GameIndex Downloads.

## Problem

The current GameIndex Browser is a plain `BrowserWindow` opened from the download modal. It intercepts some file navigations and Electron download events, then replays URLs through GameIndex's download engines.

That design has several gaps:

- URL replay loses browser cookies, authorization headers, POST bodies, one-time tokens, TLS behavior, and blob/data download context.
- The browser has no address bar, navigation controls, security indicator, or capture tray.
- Dynamically exposed download links that never navigate are not discovered.
- Popup magnets are denied.
- Captured files are queued immediately instead of waiting for user confirmation.
- The save folder cannot be changed after the browser opens.
- Multipart archives, deduplication, collision handling, and retry state are not modeled.
- The global app navigation guard can intercept normal resolver navigation.
- Browser capture failures are largely silent.
- Temporary torrent files have no cleanup lifecycle.

The repository's older `plans/download-resolver-spec.md` describes intended resolver behavior but is not an accurate description of the current Electron implementation.

## Goals

- Keep normal browsing inside GameIndex Browser.
- Detect files, archives, installers, magnets, and `.torrent` downloads.
- Preserve the browser's real download context by letting Electron download into a private session temp area.
- Show live capture progress in a right-side tray.
- Wait for explicit user confirmation before importing anything into GameIndex Downloads.
- Use the normal GameIndex download folder, with an in-browser folder picker.
- Keep captured items until dismissed.
- Group multipart archives automatically.
- Open the existing torrent file-selection flow for magnets and torrents.
- Keep the browser open after capture.
- Warn on every capture and make untrusted/executable content identifiable.
- Preserve existing `browserUrl` resolver behavior from plugins and custom sources.

## Non-goals

- A full browser with tabs, bookmarks, extensions, or password management.
- Automatic import without user confirmation.
- Persisting capture items across application restarts.
- Replacing the existing Download modal or Downloads page.
- Capturing every network request, API response, script, or stylesheet.
- Automatic executable installation or launching.
- Debrid-provider selection inside the browser tray.
- A new game-page button; the existing download-modal resolver entry remains the entry point.

## Approved Experience

### Browser chrome

The resolver uses a hidden native title bar and an isolated injected UI containing:

- Back, forward, reload, and stop controls.
- An address bar showing the current URL.
- A secure/insecure connection indicator and hostname.
- An external-browser action.
- A right-side capture tray.

Remote pages remain in a sandboxed `BrowserWindow` with `contextIsolation`, `nodeIntegration: false`, and no filesystem access.

### Capture discovery

The browser discovers candidates through:

- Electron `will-download` events for real file responses.
- DOM anchors with a `download` attribute.
- DOM anchors whose href is a magnet or has a recognized file extension.
- A **Capture in GameIndex** context-menu action for links.
- Popup/new-window magnet links.

Discovery is advisory: an item appears in the tray, but nothing is imported until the user confirms.

### Site-click confirmation handoff

Clicking a recognized download link is intercepted before navigation. GameIndex focuses the Download modal that opened the browser and shows a confirmation with the filename, host, size, type, and effective destination.

- Direct files use **Download** and then show live progress in the modal.
- Magnets and `.torrent` files use **Choose files** and continue into the existing file-selection step.
- If Electron already started a native download, main pauses it when possible and resumes only after confirmation.
- Closing the owning Download modal closes its browser and cancels pending downloads.

The browser tray remains available as a fallback for advisory captures and progress.

### Download staging

When Electron starts a download:

1. The resolver assigns a private temp destination under the resolver session directory.
2. Electron performs the request using the browser session, preserving cookies, POST data, authorization, TLS behavior, and blob/data context.
3. The resolver tracks `updated`, `done`, and failure state.
4. The tray shows filename, host, type, size, and live progress.
5. Completed items become eligible for import; failed items offer retry when replay is safe, or reopen the source page.

The browser stays open throughout the download. Closing the owning Download modal closes the browser and cleans up pending captures.

### Tray behavior

- Items remain until dismissed.
- Repeated URLs and download items are deduplicated.
- Multipart archives are grouped by normalized patterns such as `.part01.rar`, `.001`, and `.z01`.
- Every import requires a confirmation warning showing host, filename, size, and type. Intentional site clicks show that warning in the owning Download modal; tray confirmation remains a fallback.
- The tray uses the normal GameIndex download folder by default.
- A folder picker can change the destination for the browser session.
- Direct files are imported after completion.
- Magnets and `.torrent` files open the existing Download modal's file-selection step.

## Architecture

### Existing boundaries

- `electron/main/features/extras/resolver.ts` owns the resolver BrowserWindow and Electron session.
- `electron/main/features/downloads/manager.ts` owns GameIndex download records and engines.
- `src/components/download-modal/DownloadModal.tsx` owns the existing user-facing download and torrent file-selection flow.
- `electron/main/ipc.ts` and the preload bridge carry commands/events between main and renderer.

### Resolver shell

The resolver keeps its sandboxed page `BrowserWindow`. An isolated preload injects a shadow-DOM chrome/tray UI and communicates with main through a narrow IPC surface.

The preload-owned UI supports:

- Current URL and navigation state.
- Navigation commands: back, forward, reload, stop, navigate, open externally.
- Capture snapshots and incremental updates.
- Save-folder selection.
- Confirm, dismiss, and retry actions.
- Torrent file-selection requests.

No Node APIs, filesystem paths, or raw Electron objects are exposed to remote pages. The preload does not expose an IPC bridge to the page's main world; it owns the injected UI and handles IPC internally.

### Navigation guard

The global top-level `will-navigate` guard in `electron/main/index.ts` must exempt windows whose label starts with `download-resolver:`. The resolver's own navigation policy remains authoritative.

### Capture model

Each capture has:

- Stable capture id.
- Original URL.
- Safe filename.
- Host and scheme.
- MIME type when available.
- Expected and received byte counts.
- State: `available`, `staging`, `completed`, `failed`, `importing`, `imported`, `dismissed`.
- Whether the user has confirmed import.
- Source page/referer.
- Temp path, kept in main only.
- Multipart group id when applicable.
- Imported download id when applicable.
- Last error and retry availability.

Capture state is session-memory only and clears when the resolver closes.

### Native session staging

`will-download` is allowed to proceed. Main sets a private save path on the `DownloadItem` and observes:

- `updated` for progress.
- `done` for completion or failure.
- `getFilename()`, `getURL()`, `getMimeType()`, and size fields when available.

Blob and data downloads use the same staging path instead of Electron's native save dialog.

### Direct-file import

Add a manager API equivalent to:

```ts
importCompletedFile(options: {
  captureId: string;
  tempPath: string;
  filename: string;
  destinationDirectory: string;
  sourceUrl: string;
  gameId: string | null;
  gamePoster?: string | null;
  sourceName: string;
  autoExtract: boolean;
  referer?: string | null;
}): Promise<DownloadRecord>
```

Behavior:

- Validate that the temp path is inside the resolver staging directory.
- Sanitize the filename.
- Resolve a collision-safe final path inside the selected destination.
- Move the file when possible; stream-copy with progress when a cross-volume move is required.
- Create a real direct-download record with final size and completion state.
- Emit normal download progress/completion events.
- Remove the staging file after a successful move/copy.

### Torrent handoff

For magnets and completed `.torrent` files:

1. Validate the source.
2. For `.torrent`, keep the session-downloaded temp file; do not import it as a direct file.
3. Request torrent metadata in list-only mode.
4. Emit an app event carrying the source, game identity, destination, and source metadata.
5. The renderer opens the existing Download modal at its file-selection step.
6. The existing torrent creation flow resumes with the user's selected files.
7. Temp torrent files are removed when the resolver closes or the capture is dismissed after handoff.

### Multipart grouping

A pure grouping helper:

- Normalizes split-volume suffixes and part numbers.
- Groups consecutive parts from the same host/release.
- Preserves numeric part order.
- Does not merge unrelated files with similar names.
- Allows one confirmation/import action for the whole group.

### IPC and events

Add typed resolver commands for:

- `resolver_get_state`
- `resolver_navigate`
- `resolver_set_save_path`
- `resolver_confirm_capture`
- `resolver_dismiss_capture`
- `resolver_retry_capture`
- `resolver_request_capture`
- `resolver_confirm_session_capture`
- `resolver_dismiss_session_capture`
- `resolver_retry_session_capture`
- `resolver_focus_session`
- `resolver_close`

Add events for:

- `resolver-state-changed`
- `resolver-capture-updated`
- `resolver-capture-confirmation-requested`
- `resolver-capture-confirmed`
- `resolver-torrent-selection-requested`
- `resolver-error`

The existing `gi:invoke` / `gi:event` transport is reused.

## Security

- Every capture requires explicit confirmation.
- Executable and untrusted-host captures receive additional visual emphasis.
- Filenames are sanitized and final paths must remain inside the selected destination.
- Temp paths never leave main.
- Remote pages cannot access the preload IPC surface; only the injected resolver UI can invoke it.
- The injected UI uses inline assets only; no remote scripts or stylesheets.
- Redirect targets and popup schemes are validated.
- Capture items are deduplicated and bounded to prevent unbounded memory growth.
- Temp files are cleaned on dismissal, successful import, and resolver close.

## Files Changed

Expected implementation files:

- `electron/main/features/extras/resolver.ts`
- `electron/main/features/extras/resolverCapture.ts` (new pure capture/grouping model)
- `electron/main/features/downloads/manager.ts`
- `electron/main/features/downloads/types.ts` or adjacent type module
- `electron/main/commands/extras.ts`
- `electron/main/commands/downloads.ts`
- `electron/main/index.ts`
- `shared/ipc-contract.ts`
- `shared/resolver.ts`
- `electron/preload/index.ts`
- `electron/preload/resolver.ts` (new injected UI bridge)
- `src/components/download-modal/DownloadModal.tsx`
- `src/components/download-modal/ResolverCapturePanel.tsx`
- `src/components/download-modal/types.ts`
- Resolver-related styles and renderer event handling

Expected tests:

- Pure capture-state, dedupe, and multipart grouping tests.
- Resolver BrowserWindow/session integration tests.
- Direct-file import and path-safety tests.
- Torrent handoff tests.
- Site-click interception and native pause/resume tests.
- Main Download modal confirmation/progress tests.
- Chrome/tray UI tests.
- Global navigation-guard exemption test.
- Existing resolver and download-modal regressions.

## Testing Strategy

### Unit tests

- File/magnet/torrent classification.
- Capture deduplication.
- Multipart grouping and ordering.
- Filename sanitization and path containment.
- Capture state transitions.
- Collision-safe destination naming.
- Retry eligibility.

### Electron integration tests

- `will-download` stages into the private temp directory.
- Progress events update the tray.
- Blob/data downloads are staged.
- Confirmation imports a completed file and emits a download record.
- Failed staging surfaces an error and retry state.
- Torrent captures request list-only metadata and renderer file selection.
- Resolver navigation is not blocked by the global guard.
- Popup magnets become captures.
- Temp files are cleaned on dismissal and close.

### Renderer tests

- Chrome reflects URL/navigation state.
- Tray renders staging/completed/failed/imported items.
- Folder picker updates the session destination.
- Every confirmation shows host, filename, size, and type.
- Torrent handoff opens the existing file-selection step.
- Existing plugin `browserUrl` flows still open the enhanced resolver.

### Project checks

Run:

- Focused resolver/download tests.
- `npm test`.
- `npm run typecheck`.
- `npm run lint`.
- `npm run build`.
- `git diff --check`.

## Acceptance Criteria

- GameIndex Browser has lightweight navigation chrome and a right-side capture tray.
- File links and real browser downloads appear in the tray.
- Downloads retain browser cookies, POST data, authorization, and blob/data context.
- Live progress is visible.
- Nothing is imported before explicit confirmation.
- Every capture shows a safety warning.
- The destination can be changed in the browser.
- Direct files appear in GameIndex Downloads with correct names and completion state.
- Multipart archives are grouped and imported in order.
- Torrents and magnets open the existing file picker.
- The browser remains open after capture.
- Items remain until dismissed.
- Failures are visible and retryable where safe.
- Normal resolver navigation works despite the global guard.
- Temp files are cleaned up.
- Existing download-modal resolver behavior continues to work.

## Rollout and Compatibility

- No database migration is required.
- Existing plugin `browserUrl` results continue to use the resolver.
- Existing direct and torrent download engines remain unchanged.
- Capture state is ephemeral and session-scoped.
- The enhanced resolver can ship as a normal application update.
