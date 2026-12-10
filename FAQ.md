# GameIndex FAQ

> New here? Do these three things and you have a working library in about five
> minutes:
>
> 1. Finish the setup wizard (UI style, language, features, downloads folder).
> 2. Connect one store in **Settings → Stores & accounts**, or drop a game folder
>    onto the Library.
> 3. Open **Settings → Overview** — it shows a live checklist of anything still
>    missing.

**Contents**

- [Before you install](#before-you-install)
- [Getting your library in](#getting-your-library-in)
- [Playing and tracking](#playing-and-tracking)
- [Finding and buying games](#finding-and-buying-games)
- [Saves, backups and privacy](#saves-backups-and-privacy)
- [When something goes wrong](#when-something-goes-wrong)
- [For the curious](#for-the-curious)
- [What is not here yet](#what-is-not-here-yet)
- [Still stuck](#still-stuck)

---

## Before you install

### What is GameIndex, in one paragraph?

It is one window for all the PC games you own, wherever they came from. Steam, GOG,
Epic, Humble, Rockstar and Ubisoft entries sit in the same grid as a DRM-free folder
you imported by hand and a console ROM managed through an emulator. On top of that
grid you get playtime and sessions, an in-game overlay, achievements, save snapshots,
mods, storage tools, deals, wishlists and news.

*Everything is stored in SQLite on your machine (`db/`) with regenerable images in
`cache/` next to it. There is no GameIndex server in the middle.*

### Is it free?

Yes. GameIndex is open source under the MIT license. There are no ads, no paid tiers
and no in-app purchases. You only pay for the games themselves, from whatever store
you buy them.

### Do I need an account or an internet connection?

No account, ever. You can use the entire library, launching, notes and sessions
offline. Only the online features — store sync, metadata, artwork, prices, news and
updates — need a connection.

*There is no GameIndex account service and no analytics SDK. Requests go only to the
services behind features you turn on.*

### What do I need to run it?

- **Windows 10 or 11, 64-bit.** The Electron build bundles Chromium, so there is
  nothing else to install.
- **A modern 64-bit Linux distribution.** Use the AppImage (`chmod +x` and run) or
  the `.deb`. Linux works, but has rougher edges around Wayland overlays and video
  capture — see the [Linux guide](./docs/linux-wine-proton.md).

### Is there a macOS or mobile version?

No. A macOS packaging target exists, but no build is produced, published or tested,
and there is no phone app. Windows and Linux only.

### Does it replace Steam, GOG or Epic?

No — it sits in front of them. Think of it as the shelf, not the shop. Store clients
you already use stay installed, because a store-managed game usually needs its
client to launch and to verify ownership.

*For a few DRM-free titles, especially some Epic and GOG installs, GameIndex can
start the executable directly and skip the store client entirely.*

### Will it move or delete my game files?

It reads where games are installed and launches them. It only changes files when you
explicitly ask: moving a game folder between drives in **Storage**, exporting a
`.gibak` backup, or taking a save snapshot. Removing a game from the library removes
the entry, not the installation on disk.

### Is it safe to let it scan my drives?

Yes, with the usual caveats of any app that indexes your PC. It reads folder names
and executable paths to find games. Credentials for stores go through the operating
system's encrypted storage (DPAPI on Windows, the OS keyring on Linux). Nothing from
your library is uploaded.

*Two exceptions worth knowing: a `.gibak` backup is not encrypted, and when the OS
keyring is unavailable (for example some Linux setups) secrets fall back to
unencrypted storage in the local `kv` database — keep the app data folder private
in that case.*

### Windows says the publisher is unknown. Is that normal?

Yes. Release builds are not code-signed, so SmartScreen treats a fresh download as
suspicious. Download from the repository's releases page, or build the app yourself
from source and compare.

---

## Getting your library in

### What does the setup wizard ask me?

Once, on first launch: a UI style, accent colour, language, interface density, which
features you want enabled, and where downloads should go. Every choice is reversible
later in Settings, and the wizard can be re-run from **Settings → Overview**.

### How do my games get into the library?

Three routes, and they all end up in the same grid:

| Route | How | Best for |
|---|---|---|
| **Connect a store** | **Settings → Stores & accounts** → sign in or paste a key → sync | Libraries you already own in Steam, GOG, Epic, Humble |
| **Import a folder** | Point GameIndex at a game folder; it finds executables, suggests the main one, and matches the game against IGDB | DRM-free games, old discs, portable builds |
| **Add emulator platforms** | Add a platform and its ROM folder; GameIndex checks firmware and groups multi-disc games | Console games you emulate |

### Do I have to connect anything?

No. A library made only of imported folders is fully supported. Store connections add
convenience — ownership sync, artwork, achievements — but nothing in the app requires
one.

### Which stores work today?

| Store | What you get |
|---|---|
| **Steam** | Owned-games sync through a Web API key; launch, achievements, Steam reviews, player counts |
| **GOG** | In-app sign-in, library sync |
| **Epic** | In-app sign-in, library sync |
| **Humble** | In-app sign-in, library sync |
| **Rockstar Games Launcher** | Installs detected on disk |
| **Ubisoft Connect** | Installs detected on disk |
| **Battle.net, EA app, Xbox / Microsoft Store, itch.io** | **Beta** local-library connectors — they read what is already installed and may break when a client changes its format |

### Why does Steam want an API key?

Steam does not offer a normal sign-in for reading someone's owned games, so GameIndex
uses Valve's free [Web API key](https://steamcommunity.com/dev/apikey). Paste it in
**Settings → Stores & accounts**. It is not your password, it is stored locally with
the other credentials, and you can revoke it at any time from Steam.

*Owned-games sync also needs your Steam profile and game details set to public. That
is the single most common reason a Steam sync returns zero games.*

### I connected Steam but my games are missing

Check, in this order:

1. **Profile visibility.** Steam profile and game details must be public.
2. **Did the sync finish?** Re-run it from **Settings → Stores & accounts** or the
   Overview checklist.
3. **Are they filtered out?** Clear your scope and filters, then check the **Hidden**
   tab — a hidden or filtered game is not a failed sync.
4. **Installed outside the store?** A game in an unusual folder may need a manual
   folder import.

### How do I connect GOG, Epic and Humble?

**Settings → Stores & accounts**, pick the store, and complete the sign-in in the
in-app browser window. GameIndex stores the resulting session locally as an encrypted secret when a
keyring is available (see the fallback note above).

*Sessions expire eventually — GOG cookies and Epic device codes especially. If a
store suddenly shows nothing, reconnect it before assuming the library broke.*

### What about Battle.net, EA, Xbox and itch.io?

They are beta connectors. They detect games already installed by those clients from
known folders; they do not sign in to your account or sync a full owned-games list.
Treat them as a convenience, not as complete library support.

### It matched the wrong game or cover

Open the game → **Edit**, then **Media → Refresh metadata**, or use **Search
manually** to pick the correct entry. Artwork you set yourself is locked and will not
be overwritten by a later refresh.

*If the same game appears twice, re-run the import scan so deduplication can merge
them, or hide the entry you do not want.*

### Can I add a game GameIndex has never heard of?

Yes. Add it manually, point it at the executable, and fill in name, cover and details
yourself. It behaves like any other entry: launch options, sessions, notes and saves.

### How do emulators and ROMs work?

Add a platform (for example, a PlayStation emulator), point it at your ROM folder, and
GameIndex lists the games, groups multi-disc titles, and offers a health scan for
missing files. Emulator save files and memory cards can be snapshotted too.

*GameIndex organizes files you already have; it does not download ROMs, BIOS files or
firmware.*

### Can I use it alongside Playnite, GOG Galaxy or Hydra?

Yes. It does not lock folders or install drivers into games, so several launchers can
coexist. Playtime is counted only for sessions GameIndex itself launches or sees while
it is running, so the other app keeps its own numbers.

---

## Playing and tracking

### How do I launch a game?

Press **Play** on the tile or game page. If a folder has several executables, choose
the one that should be the default; the rest stay available.

*Per game you can set command-line arguments, run as administrator, a working
directory, pre-launch and post-exit scripts, and multiple launch profiles (for
example, normal and modded).*

### Does it count playtime if I launch a game outside GameIndex?

Usually yes, while the app is running. It watches for game processes and starts a
session when one appears, which also covers a game started from its own store client.

*A launcher that immediately hands off to a child process can confuse detection. If a
session is missing, check the polling interval and exclusions, and merge duplicates in
**Activity → Sessions**. Family-shared games are deliberately left out of your totals.*

### What is the in-game overlay?

A HUD that floats above your game: a collapsed ticker with FPS, hardware readings and
capture controls, and an expandable panel with session stats, performance graphs,
captures, notes, a timer, achievements, downloads and quick settings.

It is **off by default**. Turn it on in **Settings → In-game overlay**, then press
`Shift+F1` in game. The screenshot key is `F12`; both hotkeys are configurable.

*On Windows a native Z-order guard pulls the HUD back to the front when a game steals
the topmost slot. On Linux, KDE Plasma gets a keep-above rule; GNOME and most wlroots
compositors cannot guarantee it. WARNING : This can trigger anti cheat software*

### How do screenshots and clips work?

- `F12` — screenshot, on both Windows and Linux.
- `Shift+F2` — start and stop a manual recording (Windows).
- `Shift+F3` — arm or save the rolling replay buffer (Windows).

Clips land in Reels automatically, with thumbnails, and can be trimmed from the HUD.

*Video capture shells out to `ffmpeg`. Install a private copy from **Settings →
In-game overlay → Video** (about 100 MB, once), or point at an `ffmpeg.exe` you
already have. Game audio needs a loopback device; without one the clip is saved
silent rather than with an empty track.*

### Where do achievements come from?

Five places, merged into one page per game and one overview: **Steam**,
**RetroAchievements**, **GOG**, **Epic**, and manual lists you keep yourself.

*Rarity, completion percentage, perfect games and recent unlocks are calculated across
all five, so a game with achievements in two sources shows both.*

### What is Big Picture mode?

A controller-first, ten-foot shell for a TV. Press `F11` (or `Ctrl+B`) to enter it.
It has Home, Library, Store, Discover, Friends and Settings sections plus five layout
presets: Xbox, Steam, PlayStation, Switch and GameIndex. `Esc` brings you back.

### What does the command palette do?

`Ctrl+K` from anywhere. Search games, pages, settings and actions, preview the result,
and pin commands you use often.

*Handy shortcuts elsewhere: `/` focuses search on several pages.*

### Why does the close button only hide the window?

Close-to-tray is on by default, so the app keeps running and your session keeps
counting. Quit from the tray icon, or change the behaviour in **Settings → Launching
games**.

### How do I make it look like mine?

Pick one of six UI styles (Classic, Material You 3, Steam Client, Cyberdeck, Fluent,
Liquid Glass), then choose a theme and accent. The theme creator has a live preview
and JSON import/export, and the accent can be sampled from the current game's artwork.
The **Layout Studio** rearranges navigation tabs, header buttons, sidebars and page
widgets. **Simple UI mode** hides the advanced surfaces at once.

### Which languages are available?

English, Spanish, French, German, Russian and Simplified Chinese. Change it in
**Settings → General**.

### What will my friends see?

Nothing unless you enable it. Discord Rich Presence can show the game you are playing,
the page you are browsing or the download in progress; it is optional and configured
in **Settings → Discord presence**.

### Can I add friends inside GameIndex?

Yes. It has a local-first friends list, an activity digest and messages, synced through
encrypted Nostr relays. There is no GameIndex account server and no port forwarding.

---

## Finding and buying games

### What are Store and Deals?

**Store** is an IGDB-powered catalogue with featured rails, trending and coming-soon
sections, filters, and a side-by-side comparison of up to four games. **Deals** pulls
prices from IsThereAnyDeal and CheapShark across Steam, GOG, Epic, Humble, Fanatical,
Green Man Gaming and others, and shows the best offer and savings per game.

There are also dedicated views for free-now offers, active giveaways, Xbox Game Pass
titles and Playtester.io playtests.

### Does GameIndex sell games?

No. It is a catalogue and price comparison tool. Buying happens on the store's own
site or client.

*GameIndex does not include games. Its download manager handles transfers you add, and
plugins can add search sources, but what you download and where it comes from is your
responsibility.*

### How do the wishlist and news work?

The **Wishlist** tracks release countdowns and out-now/coming-soon filters, takes a
note per game, and can share an entry to a friend in one click. **News** is a
configurable RSS briefing with unread counts, per-game headlines, saved articles,
reading history and feed management.

---

## Saves, backups and privacy

### Does it protect my saves?

Yes, if you enable it. The save suite finds save locations from a curated registry,
Steam Cloud userdata, Proton prefixes and heuristic scans, then snapshots them into
compressed `.gisave` archives — on demand, or automatically when a game exits.

Turn it on in **Settings → Game saves**. Restoring can take a safety snapshot first,
so a rollback is itself reversible. Emulator memory cards and save states have their
own snapshots under **Emulators**.

*Because it is opt-in, a fresh install is not protecting anything yet. Enable it before
you start a long RPG, not after.*

### How do I move everything to a new PC?

**Settings → App backup** → choose the domains (games, sessions, achievements,
wishlist, notes, mods, save backups, custom artwork) → **Create Backup**. You get a
`.gibak` archive. On the new machine, restore it in **Merge** mode to add on top of
what is there, or **Replace** mode for a clean restoration.

*Game install folders are not in the archive — only GameIndex's data and optionally
artwork. Encrypted credentials may need to be re-entered if the OS keyring changed.*

### Are backups encrypted?

No. A `.gibak` is a compressed archive of NDJSON files plus artwork. It is convenient
and inspectable, so treat it like any other personal data and do not post it publicly.

### Where is my data, exactly?

| Platform | Folder |
|---|---|
| Windows | `%APPDATA%\gameindex` |
| Linux | `~/.config/gameindex` |

Inside it, `db/` holds the SQLite databases and `cache/` holds regenerable images.
Data from older GameIndex builds is imported on first run where it can be read safely.

### Is anything sent to the internet?

Only what a feature you enabled needs: store APIs, IGDB metadata, artwork, price
feeds, news feeds, updates. There is no analytics or crash-reporting service.

*Credentials are encrypted via `safeStorage` when a keyring is available, friend sync is end-to-end through Nostr relays, and
plugins are sandboxed. The full detail is in the README's
[privacy section](./README.md#privacy-and-security).*

### Does it work offline?

Yes for the local parts: browsing your library, launching games, playtime, notes,
saves, storage and mods you already installed. Store sync, metadata, artwork, prices
and news need a connection.

### What happens if I uninstall?

The uninstaller removes the application. Your library database and settings stay in
the app data folder until you delete it, and your games are never touched. To start
completely fresh, delete `%APPDATA%\gameindex` (Windows) or `~/.config/gameindex`
(Linux) — but back up first if you care about playtime or save snapshots.

---

## When something goes wrong

### A store shows no games

Reconnect the account in **Settings → Stores & accounts** and run a sync. For Steam,
make your profile and game details public; for GOG and Epic, the stored session has
probably expired. Beta connectors only see what their client installed, so a game in
an unusual folder may need a manual import. Also clear filters and check the
**Hidden** tab before concluding the sync failed.

### Covers, scores or playtime are missing

Covers and catalogue data need IGDB credentials. Official installers include the
project's keys; a self-built app needs them in `.env` before `npm run build`, because
packaged builds read the values baked in at build time. OpenCritic, SteamGridDB and
Steam keys are optional and only affect their own features. Playtime is local, so it
appears only after GameIndex has launched or watched a game.

### The overlay sits behind the game

Enable it first in **Settings → In-game overlay**. Then check the game's display mode:
legacy *exclusive* fullscreen bypasses the desktop compositor, and no overlay can draw
over it reliably. Switch the game to borderless or windowed fullscreen.

*Some anti-cheat systems block third-party overlays by policy. GameIndex only uses
documented Windows window APIs — no injection or hooks — but check the game's rules. On
Linux, GNOME and most wlroots compositors do not expose always-on-top to Electron; KDE
Plasma gets a KWin rule.*

### Video recording is unavailable

Video capture is Windows-only in the Electron build. Open **Settings → In-game
overlay → Video** and press **Install ffmpeg**, or point the app at an existing
`ffmpeg.exe`. An `ffmpeg` on `PATH` is detected automatically. If clips have no game
audio, you need a loopback device such as Stereo Mix or a virtual audio cable.

### A Linux game will not start

Check the runner, prefix and graphics settings in **Settings → Linux & Proton**, then
read the per-game Wine/Proton log from the game page. A different runner (GE-Proton is
a good default) fixes many titles. Online games rejected by anti-cheat have no safe
workaround.

### FPS stays at zero

The overlay is drawing but the source is not reporting. On Windows, check that
RivaTuner Statistics Server is running and allowed to hook both 64-bit and 32-bit
processes; after a driver update, restart it. On Linux, make sure MangoHud is
installed and writing its CSV log. A launcher-only session has no frames to chart.

### A download sits at 0%

Try another source, or resolve the transfer through a debrid service so it no longer
depends on peers. If a host is blocked, it may be on the domain block list in
**Settings → Downloads & network** — remove it only if you trust it. Slow transfers
usually mean a bandwidth cap or seeding while downloading.

### A session was not recorded, or was split in two

Games started outside GameIndex are found through process polling, and a launcher that
hands off to a child process can confuse that. Check the polling interval and
exclusions in Settings. If one play session is stored as two rows, merge or edit the
extra row in **Activity → Sessions**.

### The app crashes or will not start

Open **Settings → Diagnostics** before restarting, because the newest crash report is
the most useful one and a restart can rotate it away. Export the report or copy the
**System report**, then try again with plugins and overlays disabled, re-enabling them
one at a time. There is no standalone **Reset settings** button. Set individual defaults back in
Settings, or — destructively and irreversibly — use **Wipe everything** in
**Settings → Privacy & data**: it resets the backend app settings, clears local
storage entries (keeping the first-launch flag) and reloads the app. It does not
delete your library database.

### The window scrolls badly

This is a Chromium rendering problem, most common in virtual machines, remote desktop
sessions and some Wayland setups. Start the app with `--disable-gpu` (for example,
`./GameIndex-*.AppImage --disable-gpu`). On Wayland, `--ozone-platform=x11` restores
the overlay behaviour games expect.

---

## For the curious

### What are search plugins, and are they safe?

Plain `.js` files that add extra search and download sources. They run in a QuickJS
sandbox with memory and instruction budgets and no Node, filesystem or process access —
never in the app's own context. Import one from **Settings → Search plugins**.

*A plugin is still executable code, so install only ones you trust. It cannot add tabs,
settings sections or metadata scrapers yet.*

### What can the mod manager do?

It supports Nexus Mods and Steam Workshop: installed mods, load order, conflict
detection, update checks, profiles, and a Mod Organizer 2 import. You can also browse
and bookmark mods from Discover. A Nexus API key is optional and can be entered in
Settings.

### What can Storage do?

Per-drive capacity and usage, the biggest installs, emulator and mod footprints, moving
game folders between drives, cleanup suggestions, reclaim history, and a library health
view for missing paths and stale entries.

### What is the download manager for?

Optional transfers with a queue, a time-window scheduler, bandwidth rules and
pause-on-game. It handles HTTP downloads, torrents, and AllDebrid, Real-Debrid,
Premiumize or TorBox links. It is off unless you enable it.

### Can I run it on a Steam Deck?

The Linux build runs, with compatibility settings for runners, DXVK/VKD3D, GameScope
and MangoHud. Expect rough edges: Wayland overlay stacking is compositor-dependent and
video capture is not in the Linux build.

### How do I build it myself?

You need Node.js `^20.19.0` or `>=22.12.0` and Git:

```bash
git clone https://github.com/atxoxx/GameIndex.git
cd GameIndex
npm install
npm run dev:electron
```

Copy `.env.example` to `.env` and fill in the API keys **before** `npm run build`, since
packaged builds read the values baked in at build time. `npm run dist:win` and
`npm run dist:linux` produce installers.

### Where can I read more?

| Where | What it covers |
|---|---|
| In-app **Guide** (`/docs`) | Every feature, searchable from `Ctrl+K` |
| [`docs/`](./docs) | Overlay, Linux/Proton, mods and plugin guides |
| [`knowledge.md`](./knowledge.md) | Architecture and repository conventions |
| [`electron/main/ARCHITECTURE.md`](./electron/main/ARCHITECTURE.md) | The main-process contract |
| [`todo.md`](./todo.md) | The living roadmap and known gaps |

---

## What is not here yet

These are real questions, with honest answers rather than workarounds.

| Question | Answer |
|---|---|
| **Can I sync my library between PCs automatically?** | Not yet. Export a `.gibak` and restore it on the other machine. |
| **Is there a macOS build?** | No. A packaging target exists, but nothing is built, published or tested. |
| **Is there a Flatpak?** | Not yet. AppImage and `.deb` are the Linux artifacts today. |
| **Can plugins add tabs, settings sections or metadata scrapers?** | Not yet. Plugins only add search and download sources. |
| **Can I set per-game performance profiles or custom tags?** | Not yet. Power-plan/RTSS profiles and user tags/collections are planned. |
| **Is there a community theme browser?** | Not yet. The theme creator, JSON import/export and adaptive accents ship today. |
| **Can the overlay cover exclusive-fullscreen games?** | No. Borderless or windowed fullscreen is the reliable path. |
| **Does Linux support video capture?** | No in the Electron build; the overlay ticker and screenshots do work. |

If one of these decides whether you adopt GameIndex, say so in
[Discussions](https://github.com/atxoxx/GameIndex/discussions) — that is how priority
gets set.

---

## Still stuck

Open an [issue](https://github.com/atxoxx/GameIndex/issues) with:

- your OS and GameIndex version (shown in the header and in **Settings → Overview**),
- what you expected and what actually happened,
- a screenshot if the problem is visual,
- and for launch, overlay or capture problems, the relevant log file plus whether the
  game runs in exclusive or borderless fullscreen.

For everything else, **Settings → Diagnostics** has a copyable system report and the
newest crash logs, and the in-app Guide at `/docs` answers most follow-up questions.
