# In-Game Overlay & Capture - Feature Guide

GameIndex ships an always-on-top HUD that floats over your running game, plus a native capture
toolkit for screenshots and video. The overlay is a **separate, lightweight window**: it renders only
the widgets you enable and never interrupts the game, so you can watch FPS, temperature and session
stats, take a clip, or look something up in the embedded Guides browser without alt-tabbing.

The overlay is **off by default** - turn it on in **Settings → Overlay** when you want it.

For the implementation map (Electron surfaces, commands, events), see the "In-game overlay & capture"
section of [`knowledge.md`](../knowledge.md). For Linux/Steam Deck specifics, see the
[Linux, Wine & Proton guide](linux-wine-proton.md).

---

## Table of contents

1. [At a glance](#at-a-glance)
2. [Enabling the overlay](#enabling-the-overlay)
3. [The ticker (collapsed HUD)](#the-ticker-collapsed-hud)
4. [The panel](#the-panel)
5. [Performance & telemetry](#performance--telemetry)
6. [Capture: screenshots](#capture-screenshots)
7. [Capture: video & replay](#capture-video--replay)
8. [Where captures are saved](#where-captures-are-saved)
9. [Appearance & accessibility](#appearance--accessibility)
10. [Games started outside GameIndex](#games-started-outside-gameindex)
11. [Platform support](#platform-support)
12. [Settings reference](#settings-reference)
13. [Troubleshooting](#troubleshooting)
14. [Related](#related)

---

## At a glance

| Capability | What it does |
|---|---|
| **Ticker** | A small collapsed HUD (condensed strip or gauge cluster) with live telemetry and capture chips. |
| **Panel** | An expandable panel with a labeled section rail, sub-tabs for captures/activity, and quick settings. |
| **Global hotkeys** | Toggle the HUD, take a screenshot, start/stop recording and save a replay from inside the game. |
| **Screenshots** | One-key captures with optional sound, flash and clipboard copy; recent-capture gallery. |
| **Video & replay** | Manual recording and a rolling instant-replay buffer, with game audio and optional microphone. |
| **Guides browser** | An embedded native browser inside the panel (PCGamingWiki, Steam Guides, HowLongToBeat, maps and a URL/search bar) - no external window needed. |
| **Click-through** | Let clicks pass through the collapsed ticker while you play. |
| **Adaptive look** | Glass / solid / dim backgrounds, theme + UI-style inheritance, and game-art adaptive accents. |
| **Achievement banners** | Queued, dismissible unlock banners with artwork, rarity and an optional chime. |

---

## Enabling the overlay

1. Open **Settings → Overlay**.
2. Switch **Enable overlay** on.
3. Pick a **corner** and adjust **opacity** if the default bottom-right placement is not ideal.

Once enabled, press the **toggle hotkey** in-game to bring the HUD up. It cycles through three states:
**hidden → ticker → panel → hidden**.

### Default hotkeys

| Action | Default shortcut |
|---|---|
| Toggle the overlay (hidden / ticker / panel) | `Shift+F1` |
| Take a screenshot | `F12` |
| Start / stop recording | `Shift+F2` |
| Save a replay clip | `Shift+F3` — saves the buffered window when armed, arms the buffer when not |

Every hotkey is rebindable in **Settings → Overlay**. Global hotkeys are registered by the operating
system, so they work while the game is focused. If a toggle binding conflicts with another app,
GameIndex keeps the previous binding and tells you; capture bindings are best-effort.

> **Note:** when the overlay is disabled, no hotkeys are registered at all - not even the capture
> ones. Enable the overlay to use screenshots and recording.

---

## The ticker (collapsed HUD)

The ticker is the reduced, always-visible HUD. Its layout is chosen in **Settings → Overlay → Widgets**:

- **Strip** - one condensed row: live telemetry on the left, capture controls and
  activity badges on the right, and the expand button at the end. It wraps when the
  window gets narrow and the window grows to fit.
- **Gauges** - a ring cluster for FPS, CPU/GPU and RAM usage plus CPU/GPU temperatures,
  with a session clock and a compact control row.

Older `single` and `minimal` layouts collapse into **Strip**; they no longer exist
as separate presets.

You choose which chips appear (FPS, CPU, GPU, temperatures, RAM, sparkline, session timer, mic,
record, replay, screenshot). The FPS figure is colour-graded (`≥60` good, `≥30` fair, below that
low), and a sensor that reports nothing shows a dash rather than a fake number.

**Ticker click-through** (off by default) makes the collapsed ticker ignore the mouse so your clicks
reach the game. The expanded panel is always interactive, and the toggle hotkey is the way back in.

The bell badge is an **unread** count: it starts empty on first use, increments when a new achievement
or download completes, and clears once you open **Activity → Notifications**. The read marker is
persisted, so the badge does not come back for old events.

---

## The panel

The panel is the full HUD, opened from the ticker (or by pressing the toggle hotkey a second time).
It uses the same width as the compact ticker, so expanding does not jump to a different footprint.
A labeled rail on the left lists every enabled section; the header shows the game, the live session
clock, FPS and the capture controls. The panel reopens on the section you last used.

| Section | Contents |
|---|---|
| **Session** | Current game, session clock, lifetime playtime and session controls. |
| **Performance** | FPS, CPU/GPU/RAM KPIs and rolling area graphs, plus a frametime/gauge deep-dive. |
| **Captures** | Sub-tabs: **Screenshots** (gallery) and **Clips** (recording/replay controls). |
| **Guides** | The embedded Guides browser (always available, not toggleable). |
| **Notes** | Your GameIndex game notes, editable from the HUD. |
| **Timer** | A simple play/stop timer. |
| **Activity** | Sub-tabs: **Achievements**, **Downloads** and **Notifications**. |
| **Settings** | Curated quick settings; **Open full settings** jumps to Settings → Overlay. |

Sections disappear when every widget inside them is disabled in **Settings → Overlay → Widgets**;
Guides stays regardless. Multi-widget sections split into sub-tabs instead of one long scroll.

Press `Escape` to collapse the panel back to the ticker. The `?` button in the header opens a
**hotkey cheatsheet** with every bound shortcut, and `Esc` closes the sheet without collapsing the
panel. **Open full settings** hides the HUD, focuses the main window and lands on the Overlay
settings page; the HUD comes back on the toggle hotkey.

---

## Performance & telemetry

The performance tab reads from the same collectors as the Activity page, but samples live while the
overlay is open (default every **1000 ms**; raise or lower **Update frequency** in settings). The
deep-dive shows:

- **Frame stats** - average, 1% low, 0.1% low, minimum and maximum FPS (lows are computed from the
  worst 1% / 0.1% of samples). While the deep-dive is open the sampler boosts to a **100 ms** poll
  for a denser series, and drops back to the ordinary rate when it closes. When RTSS is the FPS
  source, the Min/Max chips additionally show RTSS's own frame-level bounds from its stat window.
- **Frametime** - the frametime graph, or `1000 / FPS` when a dedicated frametime sensor is unavailable.
- **Hardware sensors** - VRAM, GPU power, CPU power and GPU core/memory clocks where the platform reports them.
- **Session peaks** - peak CPU, GPU and RAM for the current session.

Telemetry sources depend on the platform: MSI Afterburner / RivaTuner shared memory and
LibreHardwareMonitor / OpenHardwareMonitor on Windows; MangoHud and GameScope on Linux. Missing
sensors are simply omitted - GameIndex never fabricates a reading.

---

## Capture: screenshots

Press the screenshot hotkey (`F12` by default) any time the overlay is active. Options in
**Settings → Overlay → Capture**:

- **Format** - PNG (default) or JPEG.
- **Save folder** - override the default capture location.
- **Sound** and **flash** on capture.
- **Copy to clipboard** after capture.
- **Include overlay** - keep the HUD in the shot, or hide it for a clean frame.
- **Delay** - a short pause before the shutter.

The **Captures → Screenshots** section lists recent screenshots newest-first, with view, copy-path, open-folder
and delete actions. Clicking a shot opens a full-window preview with a **Back to captures** button,
previous/next controls (arrow keys work too), a position counter and an actual-size zoom toggle;
`Esc` closes the preview without collapsing the panel.

---

## Capture: video & replay

The video recorder is platform-gated (see below) and lives in **Captures → Clips** and the ticker
capture controls.

- **Record** starts a manual recording; press the record hotkey again (or Stop) to finish and save a clip.
- **Countdown** - an optional pre-roll (default off) waits after pressing Record before the capture
  actually starts, giving you a ClapShot-style heads-up. The HUD shows a live countdown during it.
- **Replay** arms a rolling buffer (default **60 s**, configurable). The replay hotkey saves the buffered
  window when the buffer is armed, and arms it when it is not.
- **Audio** - capture **game audio** (on by default) and optionally your **microphone**, choosing devices.
  Game audio uses Chromium's Windows loopback capture, so it does not need Stereo Mix or a virtual
  audio cable. An explicitly chosen dshow device still wins; a dshow loopback endpoint is only used
  when loopback capture is unavailable. Each endpoint is opened for a fraction of a second before a
  take so a hung device cannot stall the first frame.
- **Quality** - frame rate (default 60), bitrate (default 12 000 kbps), resolution scale and format.
  A hardware H.264 encoder (NVENC / Quick Sync / AMF) is used when ffmpeg reports one and "Hardware
  encoder" is on; it falls back to x264 automatically if the GPU/driver cannot open it.
- **Monitor** - the recording follows the display the game's window (or the HUD) is on, not always the
  primary one.
- **Safety** - a take refuses to start below 512 MB free space and stops gracefully (finalizing the
  clip) below 128 MB. Saved clips are registered in Reels automatically.
- **Trim** - the clip preview has start/end sliders and "Save trimmed clip" (stream copy, with an
  optional precise re-encode), plus copy-path and open-folder actions.
- **Test recording** - Settings → Overlay → Video can record a 5 s test clip to check the encoder,
  audio and output folder before a real take.

Recording and replay are mutually exclusive; a manual recording stops an armed replay. On game exit,
a running take is finalized and an armed buffer is disarmed automatically.

"Arm replay buffer with the game" (off by default) starts the buffer whenever a tracked game starts.
While a take or buffer is active, the tray tooltip and menu show it, with Stop/Save actions; if the
HUD is hidden, a one-time OS notification announces the start.

> **Note:** the **Enable video capture** toggle is enforced by the backend — with it off, the record /
> replay commands are refused and their global hotkeys are unbound (screenshots stay available).

### The recording engine (ffmpeg)

Video capture uses `ffmpeg`. **Settings → Overlay → Video → Recording engine** explains this and offers:

- **Install ffmpeg** — downloads a private static build into the app's data folder (about 100 MB, once),
  with live progress. Downloads resume after an interruption, the archive CRC is verified before it
  replaces a working copy, and an update check tells you when a newer build is available.
- **Choose ffmpeg.exe** — point GameIndex at a binary you already have (validated by running
  `ffmpeg -version`).
- **Re-check** — re-read the setting, the managed copy and `PATH` after an outside change.
- **Test recording** — record a short clip on the spot to verify encoder, audio and folder.

Discovery order: the picked binary → the app-managed copy → a bundled `resources/ffmpeg` (if a build
ships one) → `ffmpeg` on `PATH`. A recording never writes a silent fake clip: without a usable engine
the commands report the reason instead.

### Keeping the HUD out of the footage

**Hide the HUD while recording** is off by default. On Windows 10 2004+ the visible HUD is excluded from
the capture with `WDA_EXCLUDEFROMCAPTURE` (`setContentProtection`), so the REC chip stays on screen but
never lands in the clip — GDI, DXGI duplication and Windows Graphics Capture all honour it. Turn the
setting on to hide the HUD for the whole take instead. A replay buffer always prefers exclusion over
hiding, so the HUD stays usable while it is armed. While a take/buffer is active, the same protection
also keeps the HUD out of screenshots and screen shares (Windows behavior), including a screenshot taken
with **Include overlay** on.

---

## Where captures are saved

By default both screenshots and clips land in a per-game folder:

- **Windows:** your Videos folder's `Captures\<Game>` — read from the Explorer shell-folder
  settings, so a redirected location (OneDrive, or a moved Videos library) is honoured
- **Linux / macOS:** `$HOME/Videos/Captures/<Game>`

Names follow `Capture_<date>_<time>.(png|jpg)`, `Record_<date>.mp4` and `Replay_<date>.mp4`. Override
the location with **Screenshot folder** / **Video folder** in settings, or open the folder straight
from the Captures → Screenshots section.

The Community page's **Captures** tab is a separate gallery that scans your Steam, system and custom
screenshot folders and adds grouping, favourites, a lightbox and slideshow playback.

---

## Appearance & accessibility

- **Theme inheritance** - the HUD is a separate Electron window, so it applies the same persisted
  `data-theme`, UI style, accent override and adaptive palette as the main window. A theme, UI-style or
  accent change repaints an already-open overlay immediately; no restart is needed.
- **Game-driven accents** - with **Adaptive** the HUD derives its whole palette from the running game's
  artwork. With **Automatically use active game palette** (and a non-adaptive theme) the running game's
  accent re-tints the HUD chrome while your chosen surfaces stay put. A manual accent override is
  preserved when both adaptive options are off.
- **Background style** - `glass`, `solid` or `dim`, with adjustable blur and opacity. The transparent
  Electron window uses a CSS glass fallback; a native behind-the-game backdrop is reported as
  unsupported by the current Electron shell, and the setting is kept for future platform support.
- **Panel density** - `comfortable` (default) or `compact`. Density changes spacing and chart height
  only; **Text size** stays a separate accessibility control.
- **Idle fade** - optional in both the ticker and panel. After 5 seconds without mouse hover or input,
  the overlay fades to the chosen opacity; hovering or interacting restores it immediately, and moving
  away starts a fresh 5-second timer.
- **Achievement banners** - new unlocks queue a compact banner at the HUD's corner; while collapsed it
  grows the ticker, while the panel is open it floats above the section. Duration and the optional
  chime are configurable, and the feed stays available under **Activity  Notifications**.
- **Accessibility** - reduce effects (performance mode), high-contrast mode and text scaling.
- **Position** - pick a corner, or drag the HUD; a manually dragged position is remembered and is
  clamped back onto a surviving monitor after display changes.

---

## Games started outside GameIndex

**Detect the current game** (on by default) lets the overlay appear for a library title you launched
directly from Steam, your desktop shortcut or an emulator. The detector matches the running process
(by executable, install folder or, for ROMs, the emulator command line) and adopts it as a
**view-only** session: it shows telemetry and lets you capture, but it does **not** record playtime or
start a tracked session.

---

## Platform support

The overlay always opens and its hotkeys always register. What differs is whether the compositor lets
a transparent Electron window stay above the game. **Settings  Overlay** shows the active strategy
for your session instead of silently claiming support.

| Platform | Overlay stacking | Click-through | Hotkeys | Screenshots | Video |
|---|---|---|---|---|---|
| **Windows** | Native always-on-top (`screen-saver` level) plus a native Z-order guard that re-asserts `WS_EX_TOPMOST` when a game steals it | Yes | Electron global shortcuts | `desktopCapturer` | ffmpeg (installable in Settings, `PATH`, or a picked binary) |
| **Linux - X11** | Window-manager "above" state | Yes | Electron global shortcuts | `desktopCapturer` | Not in the Electron build |
| **Linux - Wayland (KDE)** | KWin keep-above script over D-Bus | No (no Wayland protocol) | Electron global shortcuts where the portal allows | `desktopCapturer` / portal | Not in the Electron build |
| **Linux - Wayland (GNOME/wlroots/other)** | No confirmed keep-above integration; the HUD opens but a game may cover it | No | Depends on the desktop portal | Portal-dependent | Not in the Electron build |
| **macOS** | Builds; HUD is not a supported surface | - | - | - | Not supported |

**Exclusive fullscreen:** no window API can put an overlay above a *legacy exclusive* fullscreen swap chain — Windows bypasses the desktop compositor there. Windows and X11 work reliably over borderless-windowed and fullscreen-optimised games, and the Windows guard re-raises the HUD whenever a game, launcher or anti-cheat overlay steals the topmost slot; after three lost fights in 15 seconds GameIndex shows a one-time OS notification explaining that the game keeps covering the HUD. Switching the game to borderless/windowed fullscreen is still the reliable path. Linux Wayland compositors do not expose a portable always-on-top protocol to Electron, so GameIndex installs a KWin rule on KDE and reports the limitation everywhere else (including GNOME and most wlroots compositors).

**Anti-cheat:** the guard only calls documented Win32 window APIs from GameIndex's own process — it does not inject into, hook or patch the game. Some anti-cheat systems still restrict third-party overlays; check the game's policy, and use borderless windowed mode if a title refuses to show the HUD. Settings → Overlay → Video carries the same warning.

On Wayland there is no input pass-through protocol, so the click-through ticker option is disabled and
the toggle hotkey is the way back to the HUD. Linux video capture is not implemented in the Electron
build; screenshots use Chromium's desktop capture and may show a portal prompt.

---

## Settings reference

| Setting | Default | Notes |
|---|---|---|
| Enable overlay | off | Master switch; nothing binds until it is on. |
| Toggle hotkey | `Shift+F1` | Cycles hidden → ticker → panel. |
| Screenshot hotkey | `F12` | Best-effort registration. |
| Record hotkey | `Shift+F2` | Starts/stops a manual recording. |
| Save replay hotkey | `Shift+F3` | Saves the buffered window when armed; arms the buffer when not. |
| Corner | bottom-right | Or drag the HUD. |
| Opacity | 0.9 | |
| Ticker layout | strip | strip / gauges. Legacy `single`/`minimal` load as strip. |
| Panel density | comfortable | comfortable / compact (spacing + chart height). |
| Panel section | last used | Reopens on the section you last viewed. |
| Background | glass | glass / solid / dim. |
| Reduce effects | off | Performance mode. |
| High contrast | off | |
| Text scale | 1.0 | |
| Ticker click-through | off | Collapsed ticker only. |
| Idle fade | off | After 5 seconds without hover/input, fades either overlay view to the chosen opacity (default 45%). Hover/input restores it. |
| Faded opacity | 45% | Absolute opacity for the idle fade; capped at the normal overlay opacity. |
| Idle hide | off | Fully hides the collapsed ticker after the chosen idle seconds (the toggle hotkey brings it back). |
| Update frequency | 1000 ms | Live telemetry interval; the deep-dive temporarily boosts it to 100 ms. |
| Detect current game | on | Adopts externally-launched titles (view-only); any foreground fullscreen app counts as a generic session when no library title matches. |
| Achievement banners | on | Queued unlock banners in the HUD. |
| Achievement duration / sound | 6 s / off | 2–20 s; optional chime. |
| Screenshot format | PNG | PNG / JPEG. |
| Screenshot sound / flash / clipboard | on | |
| Video FPS / bitrate | 60 / 12 000 kbps | |
| Output format | MP4 | MP4 / MKV / WebM; the encoder picks a codec per container. |
| Hardware encoder | on | NVENC / Quick Sync / AMF when available; x264 fallback. |
| Recording tones | on | Tone when a take starts/stops. |
| Arm replay with game | off | Starts the replay buffer when a tracked game starts. |
| Recording countdown | off | Optional pre-roll before a recording actually starts (max 10 s). |
| Replay buffer | 60 s | 5–600 s. |
| Game audio / microphone | on / off | Game audio uses Windows loopback capture (no Stereo Mix needed). |
| Recording engine | auto | Install ffmpeg in-app, pick `ffmpeg.exe`, or use `PATH`; see **The recording engine**. |
| Hide HUD while recording | off | Off keeps the HUD visible but excluded from the capture (Windows 10 2004+). |

---

## Troubleshooting

- **Hotkeys do nothing.** The overlay is probably disabled - hotkeys are only bound when it is on.
  On Wayland, global hotkeys need the XDG Desktop Portal; a session without one cannot deliver them.
- **Screenshot on Wayland shows a prompt.** Chromium's desktop capture goes through the portal; confirm it once per session.
- **No FPS in the HUD.** Install/launch a sensor source - RTSS/MSI Afterburner (Windows) or MangoHud (Linux).
  Missing sensors render as a dash, never a wrong number.
- **Recording is unavailable.** Open **Settings → Overlay → Video** and press **Install ffmpeg** (or
  choose an existing `ffmpeg.exe`). Video capture is Windows-only in the Electron build; macOS and Linux
  have no video recorder. Use **Test recording** to check the pipeline without starting a game.
- **A recording has no game audio.** Modern Windows often hides Stereo Mix; GameIndex captures the
  system mix through Windows loopback instead, and only falls back to a dshow device when Chromium
  loopback is unavailable. Check the device dropdown if you pinned a specific endpoint.
- **The clip has a freeze after pausing.** Pause/resume is not part of this build; a take runs until
  stopped (or the disk guard stops it).
- **The HUD sits behind the game (Linux Wayland).** Check the note in **Settings  Overlay**: KDE gets a
  KWin keep-above rule; GNOME and most wlroots compositors do not expose always-on-top to Electron. Use
  borderless-windowed mode for the game, or run the X11 session.
- **A notification says the overlay is covered (Windows).** The native guard lost the Z-order fight three
  times in 15 seconds: the game (or its anti-cheat/launcher overlay) keeps re-asserting a fullscreen
  topmost window. Switch the game to borderless/windowed fullscreen; a legacy exclusive-fullscreen game
  cannot be overlaid by any app.
- **The theme changed but the HUD did not.** The overlay follows the main window through the shared
  theme event and storage. Re-open with the toggle hotkey; if it persists, the overlay window may have
  been reloaded while the main window was hidden - the next settings/theme change re-syncs it.
- **Achievement banners do not appear.** Enable **Achievement banners** in Settings  Overlay. Sources
  that only sync achievements later still feed the Activity  Notifications list, but a banner needs a
  live `achievement-unlocked` event from a supported source.
- **The HUD is in the way.** Set it to click-through, move it to another corner, shrink it, or bind an
  easier toggle hotkey.
- **Clicks go through, but I cannot open the panel.** With click-through on, use the toggle hotkey -
  the collapsed ticker does not accept the mouse.

---

## Related

- [Linux, Wine & Proton guide](linux-wine-proton.md) - Wayland/X11 specifics, GameScope and MangoHud.
- [Mods Discover guide](mods-discover.md) - the multi-source mod browser.
- [`knowledge.md`](../knowledge.md) - the overlay/capture implementation map.
- Settings → **Overlay** and Settings → **Discord** in-app.
