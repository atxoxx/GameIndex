# Download Modal Redesign — Design Spec

Date: 2026-12-11
Status: Approved (design choices confirmed with user)
Scope: `src/components/download-modal/` game-source search/download modal only.
Out of scope: `AddDownloadModal`, `DownloadStatsModal`, Downloads page/popover, backend/IPC contracts.

## Decision summary

| Decision | Choice |
|---|---|
| Layout | Hybrid A+B: hero "best pick" card on top + split results/detail below |
| Modal width | Wide, ~980px (`min(980px, 94vw)`), height capped `min(88vh, 840px)` |
| Expert toggle | In-modal `SegmentedControl [Simple \| Expert]` in header; persisted (`localStorage gamelib.downloadModal.expert`); first run = Simple |
| Simple/Expert split | Full split — Simple shows only hero, clean rows, one save line, Start |
| Low confidence | Amber warning inside hero ("Check this is the right game"); still pre-selected, Start not blocked |
| After Start | Unchanged lifecycle: enqueue, modal closes, toast. Toasts have no action API today, so no "View downloads" action (plain toast remains) |
| Implementation | New shell/hero/simple components + one new scoped CSS file; backend logic, state machine, and expert internals (toolbar, results pane, detail panel, compare, file selection, resolver) reused unchanged behind the toggle |

## Problems being fixed

Current modal (~2,800-line orchestrator, ~12,600 lines CSS across legacy + scoped sheets):

- Duplicated controls: source filtering 3× (rail, popover select, presets), search 2× (identical-looking re-search + local filter), open-in-browser in 3 detail branches + footer.
- Footer primary button morphs through 7 labels depending on state.
- ~15 jargon facts per row (mirrors, repacker, seeds/peers, match %, reliability %) at equal weight.
- Warnings stack above results (ownership, low-confidence, failed sources) before any pick.
- Everything expanded at once: filters, presets, batch, compare, queue preview, dossier.

## Layout (results step)

1. **Header** (existing `DownloadHeader`, gains optional `trailing` slot): cover, title, counts, close — plus the Simple/Expert segmented toggle before the close button.
2. **Hero pick card** (new `HeroPick`): the selected/recommended release.
   - Eyebrow: "Best pick" (auto-selected recommended) or "Your pick" (after manual selection).
   - Title, one meta line: `size · source · type`.
   - Chips: Update (when newer than installed), Already downloaded. No percentages/weights in Simple.
   - Amber low-confidence strip inside hero when the pick is not a strong match.
   - Right column: "Save to" line (truncated final path + Change button reusing `handlePickSavePath`) and the ONE primary CTA. Label is fixed per result type via the existing footer ternary (`Start Download` / `Open in GameIndex Browser` / `Open in browser` / `Select files…` / `Back to website` when a resolver session is active), same dispatch (`handleStart` / `handleFetchFiles` / `handleBackToResolver`), same disabled/loading rules. Footer keeps Cancel only in this state.
   - Selecting any row below swaps hero content immediately.
3. **Split below hero** (new `SimpleResults`):
   - Left: "Other options · N" heading, flat clean rows (title + `size · source · type` + Update/Downloaded chips + recommended star), weak matches collapsed behind the existing show/hide toggle line, local "Show more" paging (initial 40).
   - Right: "About this release" — description when present + max 4 facts (Size, Source, Type, Uploaded). No duplicate CTA.
4. **Expert mode** reveals the existing surfaces unchanged: `SourceNavigator`, `DownloadToolbar` (re-search, local filter, filters popover, presets, batch toggle), grouped `ResultsPane` with sort headers, `DetailPanel` (mirrors, version picker/comparison, debrid, choose-files, save-path picker with disk check, technical disclosure), `QueuePreview`, `CompareTray`/`CompareDrawer`, confidence warning banner, failed-sources strip.
5. **Simple-mode defaults enforced on toggle-off:** batch mode exited, compare closed, `useDebrid=false`, `chooseFiles=false` — Simple always downloads all files with default settings, category semantics explicit today in batch-confirm copy.
6. **Failed sources in Simple:** auto-retry search once per open; strip rendered only in Expert.

## Unchanged flows

- All 7 steps (`checking`, `results`, `starting`, `error`, `fetching_metadata`, `file_selection`, `resolver_capture`) and transitions.
- `DownloadModalProps {gameName, gameId?, gamePoster?, steamAppId?, onClose}` and the `src/components/DownloadModal.tsx` re-export; all `invoke`/`listen` channel names; `searchDownloadsStream`; `DownloadContext` actions; temp-torrent cleanup semantics; 30s metadata / 90s search timeouts.
- Sub-flows keep their components: `FileSelection` (reachable in Expert via choose-files, or forced by resolver torrent selection), `ResolverCapturePanel`, `StepStates`, `OwnershipBanner` (still shown in both modes; it is one dismissible line/card).
- Keyboard: Esc/backdrop rules per step, focus trap, `/`+Ctrl+F (Expert filter), arrows/Enter. Arrow navigation in Simple follows the flat sorted list; in Expert the existing grouped visible-id order. Enter on a focused simple row selects it (row is focusable, labelled); Enter elsewhere in results still starts via existing handler selectors (extended to simple rows).
- Persistence: last path/auto-extract/subfolder/filters/presets unchanged, plus the new expert-mode key.
- i18n: existing `downloadModal.*` keys reused wherever possible; new keys added to `en.ts` only (other locales fall back to English per `LanguageContext`).

## Files

New:

- `src/components/download-modal/HeroPick.tsx` — hero card + shared `downloadTypeLabelKey` helper.
- `src/components/download-modal/SimpleResults.tsx` — `SimpleResultsList` + `SimpleDetailSummary`.
- `src/styles/download-modal-v2.css` — all `.ndl2` styles (shell width/height, hero, simple rows/detail, split grid, narrow stacking). Token-based only (`--color-*`, `--space-*`, `--radius-*`, `--elevation-*`), no hex.
- `docs/superpowers/specs/2026-12-11-download-modal-redesign-design.md` — this spec.

Changed:

- `src/components/download-modal/DownloadModal.tsx` — expert state + persistence, hero wiring, Simple/Expert render switch, footer primary moved into hero for the results state, failed-source auto-retry, keyboard nav ids per mode. Orchestration logic untouched.
- `src/components/download-modal/DownloadHeader.tsx` — optional `trailing` ReactNode slot rendered before the close button.
- `src/i18n/en.ts` — new `downloadModal.modeSimple/modeExpert/modeAria/bestPick/yourPick/otherOptions/checkRightGame/lowConfidenceBody/updateForInstalled/aboutRelease/factSize/factSource/factType/factUploaded/showMoreResults` keys.

Untouched: all pure logic (`helpers.ts`, `ranking.ts`, `reliability.ts`, `sourceNavigation.ts`, `searchQuery.ts`, hooks), expert components, legacy `download.css` (still used by Downloads page/popover), all 23 existing test files (per user's implement-only preference they are not run or updated here; they will need updating for removed simple-mode UI and should be treated as the user's verification checklist).

## Accessibility

Portal + `role=dialog`/`aria-modal` retained; focus trap and restore unchanged; segmented toggle is a labelled radiogroup; simple rows are focusable options in a labelled listbox with `aria-selected`; hero CTA keeps visible label + icon; low-confidence strip uses `role=alert` semantics via existing warning pattern; counts remain `aria-live` where they existed.

## Responsive

Modal `min(980px, 94vw)` × `min(88vh, 840px)`. Below ~820px viewport the simple split stacks (list, then detail) inside the scrolling body; hero right column wraps under the title block. Expert compact tabs (≤1000px, existing) unchanged.

## Risks

- Expert internals assume the old split layout heights; hero adds vertical space in Expert too (hero is shown in both modes so selection state stays visible). The modal body scrolls, so worst case is more scrolling in Expert at small heights — acceptable, matches shell cap behaviour.
- `handleSelectResult` auto-switches compact tab on narrow windows; in Simple the detail summary is always visible, so the switch is a no-op visually.
- Existing tests referencing removed-in-Simple elements (toolbar always visible, footer morphing label) will fail until updated; not run per user preference.
