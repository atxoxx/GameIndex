# Capture workstream — clips, reels, replay buffer

Ported from `1b4a698b:src-tauri/src/capture/` (`mod.rs`, `windows.rs`,
`audio_windows.rs`, `listing.rs`), `reels.rs`, `db/clips.rs` and
`db/schema_clips.sql`.

## Files

| File | Role |
| --- | --- |
| `types.ts` | Wire + storage shapes (camelCase, same as the Rust serde contract) |
| `args.ts` | Pure ffmpeg argv builders (region, audio maps, record/replay) |
| `encoders.ts` | Parse `-encoders`, pick NVENC/AMF/QSV, VAAPI (Linux only)/x264, per-encoder argv |
| `download.ts` | Resumable installer download, marker, CRC check, update probe |
| `media.ts` | Trim/thumbnail argv, thumbnail cache keys |
| `diskGuard.ts` | Start/stop thresholds for free disk space |
| `systemAudio.ts` | Windows loopback game audio via a hidden renderer (WebM/Opus) |
| `mediaRecorder.ts` | Electron/WGC screen recording + in-memory replay ring buffer via a hidden renderer (WebM) |
| `library.ts` | `clips.json` registry, reels, clips folder (listing/delete/reveal) |
| `ffmpeg.ts` | Engine discovery + installer, dshow (Windows) / PulseAudio (Linux) device listing, recorder/replay processes, mux/concat/trim helpers |
| `controller.ts` | One-session state machine, events, app-quit cleanup |
| `../../commands/capture.ts` | Command registration |
| `../../commands/captureVideo.ts` | MediaRecorder chunk sink (`capture_video_push` / `capture_video_end`, called from the hidden page) |
| `src/components/VideoCaptureWindow.tsx` | Hidden `?window=video-capture` page (`getDisplayMedia` + `MediaRecorder`, optional mic mixing) |

## Storage

* `userData/clips.json` — `{ version: 1, clips: ClipRow[], reels: ReelRow[] }`,
  written atomically through `state/jsonStore.ts`. One document because a clip
  delete must also remove reel items in the same write.
* Clips: `videoFolder` from the overlay settings, else the per-game
  captures folder `Videos\Captures\<game>\` shared with screenshots
  (`captureDir` in `surfaces/overlayCapture.ts`). Clips recorded before
  this layout stay in the legacy flat `Videos\GameIndex\Clips\` and are
  still listed alongside the per-game folders.
* Replay buffer: `userData/capture/replay/buffer-<stamp>-<pid>/buf_*.ts`
  (deleted when the buffer stops; a crash at worst leaves that directory).
* Manual recordings are staged as `.recording-<stamp>-<pid>.ts` next to the
  final file and are hidden from `capture_get_recent_clips` (dot prefix).

## Recording

* Backends: `videoCaptureBackend` in the overlay settings selects one of three
  recording engines.
  * `ffmpeg` (default) — the gdigrab/x11grab + dshow/pulse path described below,
    resolved in this order — the binary picked in Settings
    (`videoFfmpegPath`) → the app-managed copy in `userData/bin` → a bundled
    `resources/ffmpeg` → `ffmpeg` on `PATH`. The probe (`ffmpeg -version`) is
    cached for the session and reset by the engine commands
    (`capture_recheck_ffmpeg`, `capture_set_ffmpeg_path`). `gdigrab` captures the
    display the HUD/game is on (physical-pixel offset + size, so multi-monitor
    works), `dshow` supplies audio. Every spawn uses an argv array and
    `shell: false`; the argv builders live in `args.ts` and are unit-tested.
  * `electron` — Electron/Chromium `MediaRecorder` via a hidden `BrowserWindow`
    loading `?window=video-capture`. `getDisplayMedia` captures the display the
    HUD/game is on (the `desktopCapturer` screen source matched to the display
    id, falling back to the first screen); Windows loopback game audio and/or a
    Chromium-matched microphone can be mixed through an `AudioContext`.
    Recording is WebM (VP9/VP8 + Opus, 1 s timeslice) and needs **no ffmpeg**.
    The page pushes base64 chunks over `capture_video_push` and marks the take
    complete with `capture_video_end`; recordings are staged as
    `.recording-<stamp>-<pid>.webm` next to the final clip. Replay mode keeps a
    capped in-memory ring buffer (~512 MB, chunks older than
    `replaySeconds + 10 s` dropped); saving writes the WebM header prefix plus
    the requested trailing window as a `.webm` clip. `setDisplayMediaRequestHandler`
    is installed only for the take's lifetime (loopback audio only on Windows)
    and cleared before the hidden window is destroyed.
  * `wgc` — Windows Graphics Capture. On Windows this uses the same hidden
    Electron/Chromium capture path (Chromium selects its Windows Graphics
    Capture screen capturer on supported Windows builds; no global Chromium
    feature flag is added) and reports backend `wgc`. On non-Windows it is
    unsupported with the reason "Windows Graphics Capture is only available on
    Windows". Electron/WGC recording does not need ffmpeg; installing it is
    optional and only enables duration probing, thumbnails and trimming for the
    WebM clips.
* On Linux the same builders emit `x11grab` (`-framerate`, `-video_size`,
  `-i <display>+<x>,<y>`; display from `config.display`/`$DISPLAY`, default
  `:0`) plus `pulse` audio inputs. x11grab has no `draw_mouse` equivalent.
  Capture requires an X11 session: with no `DISPLAY` (e.g. a Wayland-only
  session) capture reports unsupported with that reason instead of faking
  Wayland support. The installer stays Windows-only, so Linux uses a system
  ffmpeg. Game audio is the default sink's `.monitor` PulseAudio source (the
  Chromium loopback path is Windows-only); the device list comes from
  `pactl list sources short`, falling back to `@DEFAULT_MONITOR@` /
  `@DEFAULT_SOURCE@`.
* The in-app installer (`capture_install_ffmpeg`) downloads a static Windows build
  (gyan.dev, then BtbN as fallback), extracts only `bin/ffmpeg.exe` and
  `bin/ffprobe.exe` into `userData/bin`, verifies `-version` and reports progress
  on `capture:ffmpeg-progress`. Serialized: a second click joins the running task.
* Game audio: `videoGameAudio` uses Chromium loopback capture (`systemAudio.ts`) —
  a hidden renderer records the Windows system mix as WebM/Opus and pushes
  base64 chunks to `userData/capture/audio`; the take is muxed onto the video
  with wall-clock offsets and then deleted. This works without Stereo Mix. An
  explicit dshow device still wins; a dshow loopback endpoint is the fallback
  when loopback capture is unavailable. Endpoints are probed for 200 ms.
* Hardware encoding: `encoders.ts` parses `ffmpeg -encoders` once and the
  recorder prefers NVENC/AMF/QSV (matching the selected container), falling
  back to x264 at spawn time when the driver cannot open it. On Linux
  `h264_vaapi` is also a candidate (last in preference), wired with
  `-vaapi_device /dev/dri/renderD128` and a `format=nv12,hwupload` filter;
  spawn failure falls back to x264 like every other hardware encoder.
* Trim/thumbnails: `media.ts` produces copy or re-encode trim argv and JPEG
  thumbnail argv; thumbnails are cached under `userData/capture/thumbs` keyed by
  path+mtime+size and served to the HUD as data URLs.
* Disk guard: refuses to start below 512 MB free and stops gracefully below
  128 MB (the take is still finalized); checked every 20 s.
* Clips are registered in `clips.json` as soon as they are finalized (manual
  takes, replay dumps, trims), so Reels sees them without a manual import.
* The replay buffer can auto-arm on `game-started` (`videoReplayAutoArm`) and is
  disarmed when the game exits; a running take is finalized on exit.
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
* No ffmpeg → with the `ffmpeg` backend `capture_is_supported` is `false`;
  start/stop/save commands throw an actionable reason and Settings offers the
  installer. Nothing is spawned and no file is written. The `electron`/`wgc`
  backends report supported without ffmpeg (WebM output; ffmpeg remains
  optional for probing, thumbnails and trim).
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
* The replay buffer is always H.264/MP4 when recorded with ffmpeg (VP9-in-TS is
  not a reliable concat path); with the `electron`/`wgc` backends it is WebM.
* `reels_get_snapshot` returns exactly `{ clips, reels }`; clips are sorted by
  `createdAt` desc, reels by `updatedAt` desc, matching the SQL DAO.
