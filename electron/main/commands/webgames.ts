/**
 * Web-game portal commands (Deals → Web games).
 *
 * Argument coercion only: browsing lives in `features/webgames/*`, the player
 * window in `features/webgames/player.ts`.
 */
import { registerCommands, type CommandHandler } from "../ipc";
import {
  fetchWebGameDetail,
  fetchWebGames,
  getWebGameGenres,
  resolveWebGamePlay,
} from "../features/webgames";
import { cacheWebGameCover } from "../features/webgames/covers";
import {
  clearWebGameStorage,
  closeWebGamePlayer,
  getWebGamePlayerPrefs,
  openWebGameCreator,
  openWebGamePlayer,
  setWebGamePlayerFullscreen,
  setWebGamePlayerPrefs,
  setWebGameVolume,
} from "../features/webgames/player";
import type { WebGameSource } from "../../../src/types/webgames";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export const webGameCommands: Record<string, CommandHandler> = {
  fetch_webgames: (args) => {
    const query: Record<string, unknown> =
      args.query && typeof args.query === "object" && !Array.isArray(args.query)
        ? { ...(args.query as Record<string, unknown>) }
        : {};
    // Contract: optional top-level `force` (bool) bypasses the list cache;
    // an optional `genre` is preserved as-is into the query.
    if (typeof args.force === "boolean") query.force = args.force;
    if (typeof args.refresh === "boolean") query.refresh = args.refresh;
    if (typeof args.genre === "string" && args.genre) query.genre = args.genre;
    return fetchWebGames(args.source, query);
  },

  fetch_webgame_detail: (args) =>
    fetchWebGameDetail(
      args.source,
      args.id,
      text(args.pageUrl) || undefined,
      args.refresh === true || args.force === true,
    ),

  resolve_webgame_play: (args) => resolveWebGamePlay(args.source, args.id),

  get_webgame_genres: (args) => getWebGameGenres(args.source),

  open_webgame_player: async (args) => {
    const source = text(args.source) as WebGameSource;
    const gameId = text(args.gameId);
    if (!source || !gameId) throw new Error("A source and game id are required.");
    let playUrl = text(args.playUrl);
    if (!playUrl) playUrl = await resolveWebGamePlay(source, gameId);
    return openWebGamePlayer({
      source,
      gameId,
      title: text(args.title) || "Web game",
      playUrl,
      pageUrl: text(args.pageUrl),
    });
  },

  close_webgame_player: (args) => closeWebGamePlayer(args.source, args.gameId),

  open_webgame_creator: (args) => {
    const source = text(args.source) as WebGameSource;
    if (!source) throw new Error("A web-game source is required.");
    return openWebGameCreator(source);
  },

  webgame_player_volume: (args) => setWebGameVolume(args.source, args.volume),

  webgame_player_fullscreen: (args, ctx) =>
    setWebGamePlayerFullscreen(args.fullscreen, ctx.window),

  get_webgame_player_prefs: () => getWebGamePlayerPrefs(),

  set_webgame_player_prefs: (args) =>
    setWebGamePlayerPrefs(
      args.prefs && typeof args.prefs === "object" ? args.prefs : args,
    ),

  clear_webgame_storage: (args) =>
    clearWebGameStorage(text(args.source), text(args.gameId) || undefined),

  cache_webgame_cover: (args) => cacheWebGameCover(text(args.url)),
};

export function registerWebGameCommands(): void {
  registerCommands(webGameCommands, { override: true });
}
