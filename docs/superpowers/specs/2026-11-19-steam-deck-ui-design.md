# Steam Deck / Handheld UI — Design

- **Date:** 2026-11-19
- **Status:** Awaiting spec review
- **Scope owner:** GameIndex desktop shell (`src/components/BigScreenLayout.tsx`, `src/bigscreen`, `src/styles/bigscreen`)
- **Reference devices:** Steam Deck (1280×800, 7"), 1080p handhelds (1920×1080)

## 1. Summary

Add a real handheld UI for Steam Deck and 1080p handhelds. Today "handheld mode" is Big Screen plus a small CSS layer: it reuses the TV shell, trusts padding tweaks, and has no touch input at all. This design introduces a dedicated **Handheld layout preset** inside Big Screen with its own home, library and game-detail compositions, a thumb-reachable bottom dock, touch gestures that sit on the same focus engine as the controller, and a low-effects performance mode for the Deck's power budget.

The desktop shell, routes and page data stay untouched. Handheld is another composition of the existing Big Screen shell, not a second application.

## 2. Decisions from steering

| Question | Decision |
| --- | --- |
| Shell approach | New Handheld preset inside Big Screen |
| Target screens | Steam Deck 1280×800 and 1080p handhelds |
| Input driver | Controller and touch are equal |
| Navigation | Bottom icon dock |
| Density | Comfortable (44px+ targets, readable type) |
| v1 surfaces | Home, Library, Game detail, Store, Wishlist, Deals, Downloads, Storage, Achievements, Settings, Docs |
| Extras | Touch gestures, performance mode, no hover-only actions |
| Activation | Auto on SteamOS plus a setting toggle |
| Preset behavior | Auto-switch to Handheld on enable, restore the previous layout on disable |
| Base UI scale | 100% |

## 3. Current state

- `src/hooks/useHandheldMode.ts` and `src/utils/handheld.ts` already expose an `auto | on | off` preference and a user-agent check for SteamOS/Deck.
- `src/components/HandheldModeBridge.tsx` sets `data-handheld` on `<html>` and enters Big Screen once per launch on detected hardware.
- `data-handheld` CSS in `src/index.css` only tightens padding, raises a few button heights and strengthens focus rings.
- Big Screen (`src/components/BigScreenLayout.tsx`) is a complete controller-first shell with five layouts (`gameindex`, `xbox`, `steam`, `playstation`, `switch`), a spatial focus engine (`useGamepad`, `useFocusable`), a route registry (`src/bigscreen/registry.tsx`) and controller legends.
- No Big Screen component handles `pointerdown`, swipe, long-press or pinch. Hover affordances exist in card surfaces. Detection is renderer-only and UA-based, which Electron on SteamOS may not satisfy.

## 4. Goals and non-goals

### Goals

1. A 1280×800-first composition that looks deliberate, not like a shrunken TV UI.
2. Every action reachable by touch and by controller, with visible controls rather than hover reveals.
3. Thumb-reachable navigation and 44px+ targets on the Deck, scaling cleanly to 1080p.
4. Deck-appropriate performance: no backdrop blur, no heavy animation, no video backdrops while the mode is active.
5. Automatic on SteamOS, explicit and reversible elsewhere.
6. Handheld and existing TV layouts coexist without regressing the desktop app.

### Non-goals

- No separate handheld shell, router or page set.
- No bespoke layouts for News, Friends, Community, Emulators, Mods, Ports or Reels in v1. They inherit the shell, touch layer and performance mode only.
- No on-screen keyboard implementation. Steam's OSK continues to drive text fields.
- No re-encoding of game data, no new backend endpoints except one read-only hardware probe.
- No changes to the desktop UI thresholds or existing Big Screen presets.

## 5. Approach

**Chosen: Handheld preset with dedicated compositions, shared shell.**

Add `handheld` to the preset registry, give it its own home, library and detail compositions built from the existing shared primitives, and tune the shell with a handheld stylesheet. Store, Deals, the System views and Docs keep their existing Big Screen components and receive the handheld CSS and touch behavior.

Alternatives considered:

- **Reuse the Switch composition verbatim with CSS overrides.** Fastest, but square tiles and the TV-sized info strip do not fit a 7" landscape screen, and it would not justify a new preset.
- **Dedicated handheld shell outside Big Screen.** Best possible fidelity per screen, but duplicates navigation, focus, legends, routes and ten surfaces. Rejected for cost and regression risk.
- **CSS-only adaptation.** Does not deliver equal touch input, gestures or performance mode. Rejected.

## 6. Architecture

### 6.1 Preset registration

- `src/bigscreen/presets.ts`
  - Add `"handheld"` to `BigScreenPresetId` and to the `HomeParadigm`, `LibraryParadigm` and `DetailParadigm` unions as `"deck"`.
  - Register one preset: `nav: "icons"`, `placement: "bottom"`, `home: "deck"`, `library: "deck"`, `detail: "deck"`, `cardShape: "landscape"`, `motion: "flat"`, `navVisibility: "always"`.
  - `DEFAULT_PRESET` stays `"gameindex"`. `PRESET_CYCLE` automatically includes the new layout, so `LayoutPicker` and `PresetPicker` list it without changes.
- `src/bigscreen/presets.test.ts`
  - Update the expected id list to six.
  - Replace the placement assertion with an explicit map: `steam` side, `switch` and `handheld` bottom, everything else top.
  - The "every layout has its own composition" assertion keeps working because `"deck"` is a new paradigm value.

### 6.2 Compositions

New components in `src/components/bigscreen/layouts/`:

- `home/HandheldHome.tsx`
  - Compact spotlight for the last played or selected game: art, title, platform, playtime, **Play** and **Details**.
  - A **Continue playing** shelf of landscape cards (one row).
  - A **Recently added** shelf (one row, scrollable).
  - Two utility tiles: **Downloads** and **System** (`/settings`), so device management is one tap away.
  - Reuses `useHomeSections`, `useHomeSelection`, `GameShelf` and `HomeHeroActions`.
- `library/HandheldLibrary.tsx`
  - Header row: title, result count, a **Filters** button that opens the existing filter node, and a view toggle.
  - A compact selected-game strip (icon, title, Play/Details) above the grid.
  - Responsive landscape grid using `TileGrid`: 3 columns at 1280×800, 4 at 1920×1080; two rows visible above the dock.
  - Reuses `LibraryLayoutProps`, `HomeHeroActions` and `TileGrid`.
- `detail/HandheldDetail.tsx`
  - Compact header: art, title, platform and status, primary **Play** button, secondary **Details/More**.
  - Facts row, then tab chips using `DetailSectionNav` with `variant="segments"`, and `DetailPanels` content in one readable column.
  - Reuses the `useDetailController` contract from `layouts/detail/shared.tsx`.

Composition switches gain a `case "handheld"`:

- `src/components/bigscreen/BigScreenHome.tsx`
- `src/components/library/BigScreenLibrary.tsx`
- `src/components/game/BigScreenGamePage.tsx`

`SwitchHome`, `SwitchLibrary` and `SwitchDetail` stay unchanged, and their hardcoded `data-layout="switch"` roots remain correct. The new components declare `data-layout="handheld"` on their roots so the handheld stylesheet cannot leak into other layouts.

Store, Wishlist, Deals, System views and Docs are not re-composed. They inherit `data-layout="handheld"` from the shell root and receive spacing, target-size and hover fixes from the handheld stylesheet. `src/components/store/BigScreenStore.tsx` gains an `isHandheld` flag only where card density would otherwise overflow.

### 6.3 Shell and navigation

- `src/components/bigscreen/shell/BigScreenNav.tsx`
  - Treat `handheld` like the dock: `const isDock = layout === "switch" || layout === "handheld"`.
  - Labels are always visible in handheld; labels on TV dock remain focus-only.
  - Six primary sections stay as they are (Home, Library, Store, Discover, Friends, System). No registry change.
  - Every nav item keeps its `useFocusable` registration and gains a pointer handler so a tap both focuses and navigates in one gesture.
- `src/components/BigScreenLayout.tsx`
  - Resolve `handheld = prefs.preset === "handheld"`.
  - Set `data-bigscreen-perf="low"` on the shell when handheld mode is enabled and the performance setting is on.
  - Mount the touch gesture layer (below) on the content frame, not on overlays, modals or the nav.
  - Bottom dock reserves `--bs-nav-h` plus `env(safe-area-inset-bottom)`; content and the controller footer sit above it.
- Footer legend: handheld shows a compact touch/controller legend (Back, Play, More). Text comes from existing legend keys plus two new gesture keys.

### 6.4 Touch input model

Two small hooks and one component, all inside the Big Screen tree:

- `src/hooks/bigscreen/useEdgeSwipeBack.ts`
  - Pointer events on the content frame.
  - Starts only within 20 CSS px of the left edge; requires horizontal intent (|dx| > |dy|) and 72 px travel; cancels on vertical scroll.
  - Disabled while a modal, search overlay, guide, quick settings or action sheet is open, and while the target is an input, textarea or select.
  - Calls the same back resolver the shell already uses (`bigScreenParentOf`), so it never bypasses the exit confirmation on a top-level screen.
- `src/hooks/bigscreen/useLongPress.ts`
  - 500 ms hold with an 8 px movement tolerance; cancels on pointer cancel, scroll or second pointer.
  - Applied to game cards through an optional `onLongPress(game)` prop threaded through `GameShelf`, `TileGrid` and the handheld library/home cards.
  - A short haptic-style scale animation confirms the hold (CSS only, disabled in performance mode).
- `src/components/bigscreen/BigScreenActionSheet.tsx`
  - Bottom sheet listing the focused game's available actions: **Play** (or **Install / Open store** when not installed), **Details**, **Favorite / Unfavorite**, **Cancel**.
  - Focus-trapped, controller-navigable, closes on Back, Escape or backdrop tap.
  - Uses `useFocusable` for every row and announces itself with `role="dialog"` and `aria-modal="true"`.

Touch parity rules:

- A tap activates immediately; it never requires a first tap to focus and a second to activate.
- No action exists only on `:hover`. Primary actions on cards are always visible in handheld. Secondary actions move into the long-press sheet or a visible overflow button.
- All interactive elements have a minimum 44×44 target at 800p and 48×48 at 1080p.
- Native scrolling remains the drag model. Pinch-to-change-grid-density is deferred; density is a setting, and the 3/4-column rule already matches the two reference screens.

### 6.5 Performance mode

- New setting in `SettingsContext`: `handheldPerformanceEnabled` (localStorage key `gamelib.handheld_perf`, default `true`), exposed with a setter like the other booleans.
- Shell attribute: `data-bigscreen-perf="low"` when handheld mode is enabled and the setting is on.
- New stylesheet `src/styles/bigscreen/handheld.css`, imported from the Big Screen barrel:
  - `backdrop-filter: none` and solid `color-mix` fallbacks for glass surfaces.
  - No background video or animated gradient on the spotlights; static art only.
  - Shadows removed on cards and panels; borders carry separation instead.
  - Transitions capped at 80 ms; the long-press confirm animation is skipped.
  - `img` decoding stays async; large hero art is capped to 1x density.
- The rules are written under `[data-bigscreen-perf="low"]` so they can also be used outside handheld mode later.
- `prefers-reduced-motion` continues to be respected independently.

### 6.6 Activation, detection and preset switching

- Renderer detection stays as the fallback, but `HandheldModeBridge` also asks the main process once per launch.
- New read-only command `get_handheld_info` in `electron/main/commands/system.ts`, implemented beside the existing hardware probes in `electron/main/features/hardware/detect.ts` (reusing its `run()` helper and caching approach). It returns:
  - `isHandheld`: true when Linux `os-release` reports `steamos`, or DMI `product_name` matches Steam Deck (`Jupiter`, `Galileo`) or a known handheld model list.
  - On Windows, the same command reads `Win32_ComputerSystem.Model` once through the existing PowerShell path, with a short timeout, and matches the same model list.
  - `reason`: `steamos`, `dmi`, `windows-model`, `none` for diagnostics.
  - The probe only reads system information; it grants no other capability.
- `src/utils/handheld.ts` keeps the preference logic. `detectHandheldHost` gains an optional hardware hint so tests can inject results without Electron.
- 1080p Windows handhelds (ROG Ally, Legion Go) are auto-detected only when their model string is in the list; otherwise the mode is available through the Settings toggle and the setup wizard. The layout itself is resolution-driven and works on those screens regardless.
- Auto-switch and restore in `HandheldModeBridge`:
  - On a false → true transition, persist the current preset to `gamelib.handheld.prevPreset` (unless it is already `handheld`) and set the preset to `handheld`.
  - On a true → false transition, restore the stored preset only if the active preset is still `handheld`. A user who picked another layout while in handheld keeps it.
  - The layout picker remains available in handheld mode; the bridge never fights an explicit choice.

### 6.7 Settings

- Desktop: `src/pages/settings/InterfaceTab.tsx` gains a **Handheld / Steam Deck** section with:
  - Mode: **Auto / On / Off** (existing `useHandheldMode`).
  - **Reduce effects on handheld** toggle bound to `handheldPerformanceEnabled`.
  - A hint that the Handheld layout is selected automatically and can be changed in the layout picker.
- Big Screen System → Preferences (`src/components/bigscreen/system/SettingsView.tsx`) gains the same mode cycle and performance toggle, using the existing `setting-cycle-btn` and focusable row pattern.
- `HandheldModeBridge` remains the only place that reacts to mode changes; settings only change the preference.
- Command palette action `act-toggle-handheld` already exists and needs no change.

### 6.8 i18n and docs

New keys in `en.ts` and all five other locales:

- `bigscreen.presets.handheld`, `bigscreen.presets.handheldBlurb`
- `settings.handheld.title`, `settings.handheld.mode`, `settings.handheld.modeDesc`, `settings.handheld.auto`, `settings.handheld.on`, `settings.handheld.off`, `settings.handheld.detected`, `settings.handheld.performance`, `settings.handheld.performanceDesc`, `settings.handheld.layoutHint`
- `bigscreen.actionsheet.title`, `bigscreen.actionsheet.play`, `bigscreen.actionsheet.details`, `bigscreen.actionsheet.favorite`, `bigscreen.actionsheet.unfavorite`, `bigscreen.actionsheet.cancel`
- `bigscreen.gestures.back`, `bigscreen.gestures.more`

Docs: append a **Handheld mode** section to `docs.bigscreen.body` in all six packs (dock, gestures, performance, how to switch). No new article.

`npm run audit:i18n` must stay at PASS.

## 7. Geometry and tokens

| Token | 1280×800 | 1920×1080 |
| --- | --- | --- |
| Bottom dock height | 64 px | 72 px |
| Dock icon | 24 px | 28 px |
| Dock label | 12 px | 14 px |
| Minimum touch target | 44×44 px | 48×48 px |
| Page gutter | 16 px | 24 px |
| Library columns | 3 | 4 |
| Card gap | 12 px | 16 px |
| Body text | 15 px | 16 px |
| Page title | 22 px | 26 px |
| Hero art height | 220 px | 300 px |
| Detail art | 96 px | 128 px |

Rules are expressed with `clamp()` and container queries where possible so a 1280×800 window and a 1280×720 window both stay sane. The `data-handheld` attribute plus `data-layout="handheld"` scope the rules; width alone must never switch the UI.

## 8. Per-surface behavior

| Surface | Composition | Handheld changes |
| --- | --- | --- |
| Home | `HandheldHome` | Compact spotlight, two shelves, Downloads/System tiles |
| Library | `HandheldLibrary` | 3–4 column landscape grid, filters button, selected-game strip |
| Game detail | `HandheldDetail` | Compact header, prominent Play, chip tabs, single column |
| Store / Store detail | Existing | Wider rows, punchier Buy/Owned targets, no hover-only wishlist |
| Wishlist | Existing | Same list density and touch targets |
| Deals | Existing | One-and-a-half cards per row, visible claim buttons |
| Downloads / Storage / Achievements | `BigScreenSystem` views | Larger rows, touch-scrollable lists, no hover reveals |
| Settings | `BigScreenSystem` settings view | Mode and performance controls, 44px+ rows |
| Docs | `BigScreenDocsPage` | Larger article text and TOC targets |
| News / Friends / Community / Mods / Emulators / Ports / Reels | Existing | Shell, touch layer and performance mode only |

## 9. Edge cases

- **Overlays:** swipe and long-press are inert while search, guide, quick settings, layout picker, modals or the action sheet are open.
- **Exit confirmation:** edge swipe on a top-level screen resolves through the shell back handler, so the Deck exit prompt still appears.
- **Scroll vs gesture:** vertical movement cancels the swipe and long-press; the content keeps native momentum scrolling.
- **Pointer plus controller:** focus memory is shared. Tapping a card updates the remembered focus for that route.
- **Preset conflicts:** if the user picks another layout while handheld is on, the bridge does not reset it on the next render; it only restores on the off transition when the active preset is still `handheld`.
- **Detection failure:** the UI is still reachable through the toggle; detection never blocks startup.
- **Windowed handheld:** a 1280×800 desktop window without handheld mode keeps the current desktop UI. The handheld preset is selectable in Big Screen but the compact chrome stays opt-in.
- **Unavailable art:** shelves fall back to solid tiles, matching existing Big Screen behavior.
- **Stale persisted preset:** `coercePreset` accepts `handheld`; an old build that does not know it falls back to `gameindex` as before.

## 10. Accessibility and input parity

- Focus rings stay visible and thicker in handheld, as today.
- The action sheet is a labelled modal with focus trapping and Escape/Back handling.
- Dock labels are always rendered in handheld, not only on focus.
- Touch targets meet the geometry table; icon-only controls carry `title`/`aria-label` through existing keys.
- No information is conveyed by hover alone.
- Performance mode reduces motion but never removes focus indication.

## 11. Testing

Automated:

- `src/bigscreen/presets.test.ts`: six presets, unique paradigms, placement map, cycle order, `coercePreset("handheld")`.
- `src/utils/handheld.test.ts`: hardware hint resolves detection, auto/on/off precedence unchanged.
- New `src/components/HandheldModeBridge.test.tsx`: auto-switch stores and applies `handheld`; disable restores the stored layout; a manual override survives.
- New `src/hooks/bigscreen/useEdgeSwipeBack.test.tsx`: threshold, horizontal intent, disabled states, back callback.
- New `src/hooks/bigscreen/useLongPress.test.tsx`: timing, movement cancel, pointer cancel.
- New `src/components/bigscreen/BigScreenActionSheet.test.tsx`: actions rendered per game state, Escape/backdrop close, focus trap.
- `src/components/bigscreen/BigScreenNav` coverage: dock branch includes handheld, labels visible.
- Shell test: `data-bigscreen-perf="low"` appears only when handheld and the setting is on.

Commands: `npx tsc --noEmit`, `npm run lint`, `npm test`, `npm run audit:i18n`.

Manual verification:

- Browser dev server at exactly 1280×800 and 1920×1080, with touch emulation and with a controller or keyboard arrows.
- Confirm no horizontal scroll on any in-scope surface, dock reachable, every primary action visible without hover.
- Confirm edge swipe, long-press sheet, and that scroll still works inside long lists.
- Confirm performance mode removes blur and animation and leaves focus rings intact.
- If a physical Deck is available, repeat the same checklist there; otherwise note that the deck-hardware pass is pending.

## 12. Phases

1. **Preset and compositions:** registry, home/library/detail components, composition switches, dock branch, base handheld stylesheet.
2. **Touch:** swipe, long-press, action sheet, pointer activation, hover audit and target sizes.
3. **Runtime:** main-process hardware probe, auto-switch/restore, performance mode, desktop and Big Screen settings.
4. **Content and polish:** i18n keys in six locales, docs section, tests, 1080p pass, final visual polish.

Each phase keeps `tsc`, lint, tests and the i18n audit green before the next one starts.

## 13. Acceptance criteria

1. With handheld mode on at 1280×800, all in-scope screens render in the Handheld layout with a bottom dock, 44px+ targets, and no horizontal overflow.
2. Every primary action is reachable by touch with one tap, and none is hover-only.
3. Edge swipe goes back; long-press on a library or home card opens the action sheet; both are inert while overlays are open.
4. Controller navigation, focus memory, legends and the back stack behave exactly as before.
5. Performance mode removes blur, backdrop video and long animation while keeping focus rings visible.
6. Handheld mode auto-enables on SteamOS, can be forced on or off in Settings, and switches to the Handheld layout on enable and restores the previous layout on disable.
7. Existing desktop and TV layouts are visually unchanged outside handheld mode.
8. `tsc`, lint, tests and the i18n audit pass; new strings exist in all six locales.
9. 1080p handhelds render proportionally, with four library columns and 48px targets.

## 14. Risks and assumptions

- **Electron UA on SteamOS:** UA detection alone is unreliable; the main-process probe is part of the design, not a nice-to-have.
- **Scroll gesture conflicts:** the thresholds above are conservative. If testing shows accidental back swipes, raise the edge band from 20 px to 16 px and the travel from 72 px to 96 px.
- **Dense Store/Deals pages:** these components were built for TV. Handheld CSS may need one structural change (row counts) rather than pure styling; the phase-2 budget includes that.
- **Performance mode visual regression:** solid fallbacks must be checked on every theme, since glass surfaces currently carry hierarchy.
- **Preset tests:** strict assertions will fail until updated; that is expected and part of phase 1.
- **Assumption:** Steam Deck's touchscreen delivers standard pointer events to Electron, and Steam's OSK handles text entry without app work.
- **Assumption:** 1080p handhelds use the same layout without auto-detection in v1; the toggle covers them.

## 15. Files and areas

New:

- `src/components/bigscreen/layouts/home/HandheldHome.tsx`
- `src/components/bigscreen/layouts/library/HandheldLibrary.tsx`
- `src/components/bigscreen/layouts/detail/HandheldDetail.tsx`
- `src/components/bigscreen/BigScreenActionSheet.tsx`
- `src/hooks/bigscreen/useEdgeSwipeBack.ts`
- `src/hooks/bigscreen/useLongPress.ts`
- `src/styles/bigscreen/handheld.css`
- `electron/main/features/hardware/handheld.ts` (probe), registered from `electron/main/commands/system.ts`
- Tests listed in section 11

Modified:

- `src/bigscreen/presets.ts`, `presets.test.ts`
- `src/components/bigscreen/BigScreenHome.tsx`
- `src/components/library/BigScreenLibrary.tsx`
- `src/components/game/BigScreenGamePage.tsx`
- `src/components/bigscreen/shell/BigScreenNav.tsx`
- `src/components/BigScreenLayout.tsx`
- `src/components/HandheldModeBridge.tsx`
- `src/utils/handheld.ts`, `handheld.test.ts`
- `src/context/SettingsContext.tsx`
- `src/pages/settings/InterfaceTab.tsx`
- `src/components/bigscreen/system/SettingsView.tsx`
- `src/components/store/BigScreenStore.tsx`
- `src/components/bigscreen/GameGrid.tsx`, `GameShelf` / `TileGrid` call sites that gain `onLongPress`
- `src/styles/bigscreen/*` barrel import
- i18n base dictionaries and `docs.bigscreen.body` in six locale packs
