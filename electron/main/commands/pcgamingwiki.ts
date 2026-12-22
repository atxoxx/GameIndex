/**
 * PCGamingWiki game data commands for the Library/Store detail tabs.
 *
 * The client resolves the page by Steam AppID first and falls back to a title
 * search, parses the page wikitext into the shared normalized record and
 * caches it for seven days. A forced refresh clears only the requested key.
 */
import { registerCommand } from "../ipc";
import {
  readKeyBoolean,
  readKeyNumber,
  readKeyString,
} from "../lib/args";
import { fetchPcgamingwikiGame } from "../features/pcgamingwiki/client";

export function registerPcgamingwikiCommands(): void {
  registerCommand("fetch_pcgamingwiki_game", (args) => {
    const appId =
      readKeyNumber(args, "steamAppId") ??
      readKeyNumber(args, "steam_appid") ??
      readKeyNumber(args, "appId");
    const title = readKeyString(args, "title");
    const pageTitle =
      readKeyString(args, "pageTitle") ?? readKeyString(args, "page_title");
    const rawForce = args.forceRefresh ?? args.force_refresh;
    const fallbackForce = rawForce === true || rawForce === "true";
    const forceRefresh =
      readKeyBoolean(args, "forceRefresh") ??
      readKeyBoolean(args, "force_refresh") ??
      fallbackForce;
    return fetchPcgamingwikiGame({
      appId: appId && appId > 0 ? Math.trunc(appId) : undefined,
      title: title?.trim() || undefined,
      pageTitle: pageTitle?.trim() || undefined,
      forceRefresh: forceRefresh === true,
    });
  });
}
