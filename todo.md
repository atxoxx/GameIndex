# Remaining work

This is the current, short list of work still open on `main`. The long, completed
Tauri-era roadmap that used to live here is preserved in git history
(`git log --follow -- todo.md`) and in the design docs under `plans/`; its setup
instructions (`npm run tauri dev`, Rust prerequisites, `src-tauri/`) no longer
apply to this Electron build.

For the user-facing summary of the same items, see the
[README roadmap](./README.md#roadmap).

| Priority | Item | Notes |
| --- | --- | --- |
| Planned | **Per-game performance profiles and user tags/collections.** | Windows power plan and RTSS preset per game; user-defined tags and collections beyond smart shelves. |
| Remaining | **Flatpak packaging for Linux.** | AppImage and `.deb` targets already ship; Flatpak is the missing Linux artifact. |
| Not built | **Theme editor v2.** | Community theme browser and scheduled theme switching. The theme creator, JSON import/export and adaptive accents already ship. |
| Future | **Broader plugin hooks and a plugin marketplace.** | Plugins can currently only add search/download sources. Tabs, game context menus, metadata scrapers and settings sections are not exposed yet. |
| Known gap | **Linux video capture.** | Not in the Electron build. Wayland overlay stacking is compositor-dependent (KWin gets a keep-above rule; GNOME/wlroots do not expose always-on-top). |
| Known gap | **Exclusive-fullscreen overlay.** | Cannot be guaranteed above exclusive-fullscreen games; borderless/windowed fullscreen is the reliable path. |

## While you are here

- Changes to backend commands: read
  [`electron/main/ARCHITECTURE.md`](./electron/main/ARCHITECTURE.md) and
  [`electron/main/commands/PORTING.md`](./electron/main/commands/PORTING.md),
  then regenerate the catalogs with
  `node scripts/generate-command-catalog.mjs --write`.
- Keep [`knowledge.md`](./knowledge.md) and the project-layout/tech-stack tables
  in `README.md` in sync with the code.
- Before a PR: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`
  (plus `npm run lint:plugins` for plugin changes).
