# Capture workstream — clips, reels, replay buffer

Ported from `1b4a698b:src-tauri/src/capture/` (`mod.rs`, `windows.rs`,
`audio_windows.rs`, `listing.rs`), `reels.rs`, `db/clips.rs` and
`db/schema_clips.sql`.

## Files

| File | Role |
| --- | --- |
| `types.ts` | Wire + storage shapes (camelCase, same as the Rust serde contract) |
| `args.ts` | Pure ffmpeg argv builders (region, audio maps, record/replay) |
| `library.ts` | `clips.json` registry, reels, clips folder (listing/delete/reveal) |
| `ffmpeg.ts` | Engine discovery + in-app installer, dshow device listing, recorder/replay processes, remux/concat |
| `controller.ts` | One-session state machine, events, app-quit cleanup |
| `../../commands/capture.ts` | Command registration |

## Storage

* `userData/clips.json` — `{ version: 1, clips: ClipRow[], reels: ReelRow[] }`,
  written atomically through `state/jsonStore.ts`. One document because a clip
  delete must also remove reel items in the same write.
* Clips: `videoFolder` from the overlay settings, else
  `Videos\GameIndex\Clips` (`app.getPath("videos")`).
* Replay buffer: `userData/capture/replay/buffer-<stamp>-<pid>/buf_*.ts`
  (deleted when the buffer stops; a crash at worst leaves that directory).
* Manual recordings are staged as `.recording-<stamp>-<pid>.ts` next to the
  final file and are hidden from `capture_get_recent_clips` (dot prefix).

## Recording

* Backend: `ffmpeg`, resolved in this order — the binary picked in Settings
  (`videoFfmpegPath`) → the app-managed copy in `userData/bin` → a bundled
  `resources/ffmpeg` → `ffmpeg` on `PATH`. The probe (`ffmpeg -version`) is cached
  for the session and reset by the engine commands (`capture_recheck_ffmpeg`,
  `capture_set_ffmpeg_path`). `gdigrab` captures the display the HUD/game is on
  (physical-pixel offset + size, so multi-monitor works), `dshow` supplies audio.
  Every spawn uses an argv array and `shell: false`; the argv builders live in
  `args.ts` and are unit-tested.
* The in-app installer (`capture_install_ffmpeg`) downloads a static Windows build
  (gyan.dev, then BtbN as fallback), extracts only `bin/ffmpeg.exe` and
  `bin/ffprobe.exe` into `userData/bin`, verifies `-version` and reports progress
  on `capture:ffmpeg-progress`. Serialized: a second click joins the running task.
* Game audio: `videoGameAudio` with no explicit device now auto-selects the first
  loopback-looking dshow endpoint (Stereo Mix / `virtual-audio-capturer` / …).
  Without one the clip keeps no audio track — never a silent fake track.
* Windows has no SIGINT for children, so a manual recording writes MPEG-TS and
  is remuxed to MP4 (`-c copy -movflags +faststart`) after the process is
  terminated. If the remux fails the transport stream is kept as the clip
  instead of throwing the take away.
* The replay buffer writes uniquely named 2–10 s TS segments (`-strftime 1`,
  never overwritten). Saving copies nothing: it concatenates the newest
  finalized segments (`-f concat -c copy`) while the buffer keeps running.
  The newest (still open) segment is retried without if the concat fails.
* HUD exclusion: `setContentProtection` on Windows 10 2004+ keeps the HUD visible
  but out of every capture API (`WDA_EXCLUDEFROMCAPTURE`). `videoHideOverlay`
  (default off) hides the window instead; replay buffers always prefer exclusion
  so an armed buffer does not hide the HUD for the whole session.
* No ffmpeg → `capture_is_supported` is `false`; start/stop/save commands throw an
  actionable reason and Settings offers the installer. Nothing is spawned and no
  file is written.
* `before-quit` kills the encoder and remuxes synchronously (`spawnSync`) so a
  recording is not lost when the app closes mid-take. A hard crash of the main
  process can still orphan the ffmpeg child (Node cannot put it in a job
  object without native code); the next start reclaims abandoned staging files
  and replay buffers, and Windows will not delete files the orphan still holds.

## Behaviour notes / deviations

* `capture_is_supported` returns a **boolean** (the overlay binds it directly);
  the reason is reported by `capture_get_state().error` and the diagnostic
  `__capture_capabilities` command.
* `register_clip` fills `sizeBytes` from disk when the caller omits it (the Reels
  page imports by path only).
* `capture_delete_clip` also drops the registry row and its reel memberships, so
  the gallery cannot keep pointing at a deleted file.
* `.ts` is accepted by the listing/deletion guards because it is the
  kill-safe staging format and the remux fallback. The overlay preview cannot
  play a `.ts` file (the renderer's MIME map has no entry for it); it can be
  opened from the OS.
* Starting a replay buffer while recording finalizes the recording **and emits**
  `capture:clip-saved` (the Rust build dropped the clip silently).
* The replay buffer is always H.264/MP4 even when `videoFormat` is `webm`
  (VP9-in-TS is not a reliable concat path).
* `reels_get_snapshot` returns exactly `{ clips, reels }`; clips are sorted by
  `createdAt` desc, reels by `updatedAt` desc, matching the SQL DAO.
