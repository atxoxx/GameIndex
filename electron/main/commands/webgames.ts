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
  resolveWebGamePlay,
} from "../features/webgames";
import { cacheWebGameCover } from "../features/webgames/covers";
import {
  closeWebGamePlayer,
  openWebGameCreator,
  openWebGamePlayer,
  setWebGameVolume,
} from "../features/webgames/player";
import type { WebGameSource } from "../../../src/types/webgames";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export const webGameCommands: Record<string, CommandHandler> = {
  fetch_webgames: (args) => fetchWebGames(args.source, args.query),

  fetch_webgame_detail: (args) =>
    fetchWebGameDetail(args.source, args.id, args.pageUrl),

  resolve_webgame_play: (args) => resolveWebGamePlay(args.source, args.id),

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

  cache_webgame_cover: (args) => cacheWebGameCover(text(args.url)),
};

export function registerWebGameCommands(): void {
  registerCommands(webGameCommands, { override: true });
}
