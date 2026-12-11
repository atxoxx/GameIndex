/**
 * Steam Web API + Steam store helpers.
 *
 * Ports of the network half of `src-tauri/src/steam/{auth,sync}.rs` and the
 * name → appid lookup used by `useSteamAppId`. No new dependencies: every call
 * goes through `lib/http.ts`, which supplies the shared user-agent, timeouts
 * and retry policy.
 */
import { httpJson, httpText } from "../../lib/http";
import { getSecret } from "../../lib/secrets";

const API_BASE = "https://api.steampowered.com";

export interface SteamPlayerSummary {
  steamid: string;
  personaname: string;
  avatarfull?: string;
  profileurl?: string;
  /** Persona state: 0 offline, 1 online, 2 busy, 3 away, 4 snooze, 5 looking-to-trade, 6 looking-to-play. */
  personastate?: number;
  /** AppID of the game the player is currently in, when playing. */
  gameid?: string;
  /** Display name of the game the player is currently in, when playing. */
  gameextrainfo?: string;
}

export interface SteamOwnedGame {
  appid: number;
  name: string;
  playtime_forever?: number;
  playtime_2weeks?: number;
  playtime_windows_forever?: number;
  playtime_mac_forever?: number;
  playtime_linux_forever?: number;
  playtime_deck_forever?: number;
  /** False when the game's community stats are not visible (achievement
   *  fetches for such games are skipped — the API answers private/error). */
  has_community_visible_stats?: boolean;
  rtime_last_played?: number;
  img_icon_url?: string;
}

export interface SteamOwnedGamesResponse {
  response?: {
    game_count?: number;
    games?: SteamOwnedGame[];
  };
}

export async function fetchPlayerSummaries(
  apiKey: string,
  steamIds: string[],
): Promise<SteamPlayerSummary[]> {
  if (steamIds.length === 0) return [];
  const url =
    `${API_BASE}/ISteamUser/GetPlayerSummaries/v2/?key=${encodeURIComponent(apiKey)}` +
    `&steamids=${encodeURIComponent(steamIds.join(","))}&format=json`;
  const body = await httpJson<{ response?: { players?: SteamPlayerSummary[] } }>(url, {
    timeoutMs: 20_000,
    retries: 2,
  });
  return body.response?.players ?? [];
}

/** Owned games (`IPlayerService/GetOwnedGames`), including free-to-play titles. */
export async function fetchOwnedGames(
  apiKey: string,
  steamId: string,
): Promise<SteamOwnedGame[]> {
  const url =
    `${API_BASE}/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(apiKey)}` +
    `&steamid=${encodeURIComponent(steamId)}&include_appinfo=true` +
    `&include_played_free_games=true&format=json`;
  const body = await httpJson<SteamOwnedGamesResponse>(url, {
    timeoutMs: 60_000,
    retries: 3,
  });
  return body.response?.games ?? [];
}

export interface SteamVanityResolution {
  steamId?: string;
  resolved?: boolean;
  message?: string;
}

/**
 * Resolve a user's SteamID64 input to a canonical SteamID64.
 *
 * Accepts a bare 17-digit SteamID64 (returned as-is, no network), a
 * `steamcommunity.com/profiles/<id64>` URL (the id is extracted, no network),
 * a `steamcommunity.com/id/<vanity>` URL, or a bare vanity name (the last two
 * go through `ISteamUser/ResolveVanityURL/v1`). Never throws: an unresolvable
 * input returns `{ resolved: false, message }` so the connect form can show
 * the reason inline.
 */
export async function resolveVanityUrl(
  input: string,
  apiKey: string,
): Promise<{ steamId?: string; resolved?: boolean; message?: string }> {
  const raw = (input ?? "").trim();
  if (!raw) {
    return { resolved: false, message: "Enter a SteamID64, vanity name, or profile URL." };
  }
  if (/^\d{17}$/.test(raw)) {
    return { steamId: raw, resolved: true };
  }
  const profileMatch = raw.match(/profiles\/(\d{17})(?!\d)/);
  if (profileMatch) {
    return { steamId: profileMatch[1], resolved: true };
  }

  let vanity: string | null = null;
  const idMatch = raw.match(/\/id\/([A-Za-z0-9_-]+)/);
  if (idMatch) {
    vanity = idMatch[1];
  } else if (/^[A-Za-z0-9_-]{2,64}$/.test(raw)) {
    vanity = raw;
  }
  if (!vanity) {
    return {
      resolved: false,
      message:
        "That doesn't look like a SteamID64, vanity name, or steamcommunity.com profile URL.",
    };
  }

  const key = (apiKey ?? "").trim();
  if (!key) {
    return {
      resolved: false,
      message: "A Steam Web API key is required to resolve a vanity name.",
    };
  }

  try {
    const url =
      `${API_BASE}/ISteamUser/ResolveVanityURL/v1/?key=${encodeURIComponent(key)}` +
      `&vanityurl=${encodeURIComponent(vanity)}&format=json`;
    const body = await httpJson<{
      response?: { success?: number; steamid?: string; message?: string };
    }>(url, { timeoutMs: 20_000, retries: 2 });
    const steamId = body.response?.steamid?.trim();
    if (body.response?.success === 1 && steamId && /^\d{17}$/.test(steamId)) {
      return { steamId, resolved: true };
    }
    return {
      resolved: false,
      message:
        body.response?.message?.trim() ||
        `Could not resolve the Steam vanity name "${vanity}" — check the spelling against your profile URL.`,
    };
  } catch (error) {
    return {
      resolved: false,
      message: `Could not resolve "${vanity}" — ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

export interface SteamWishlistEntry {
  appid: number;
  priority?: number;
  dateAdded?: number;
}

/**
 * `IWishlistService/GetWishlist/v1`. An empty or private wishlist (and any
 * transport failure) returns `[]`; the caller distinguishes "nothing to
 * import" from a successful import by the empty result and must never wipe
 * an existing wishlist on it.
 */
export async function fetchSteamWishlist(
  apiKey: string,
  steamId: string,
): Promise<Array<{ appid: number; priority?: number; dateAdded?: number }>> {
  const key = (apiKey ?? "").trim();
  const id = (steamId ?? "").trim();
  if (!key || !id) return [];

  try {
    const url =
      `${API_BASE}/IWishlistService/GetWishlist/v1/?key=${encodeURIComponent(key)}` +
      `&steamid=${encodeURIComponent(id)}&format=json`;
    const body = await httpJson<{
      response?: {
        apps?: Array<{
          appid?: number;
          priority?: number;
          date_added?: number;
          added_date?: number;
          dateAdded?: number;
        }>;
      };
      apps?: Array<{
        appid?: number;
        priority?: number;
        date_added?: number;
        added_date?: number;
        dateAdded?: number;
      }>;
    }>(url, { timeoutMs: 30_000, retries: 2 });

    const rows = body.response?.apps ?? body.apps ?? [];
    const out: Array<{ appid: number; priority?: number; dateAdded?: number }> = [];
    for (const row of rows) {
      const appid = Number(row?.appid);
      if (!Number.isFinite(appid) || appid <= 0) continue;
      const entry: { appid: number; priority?: number; dateAdded?: number } = {
        appid: Math.trunc(appid),
      };
      const priority = Number(row?.priority);
      if (Number.isFinite(priority)) entry.priority = priority;
      const dateAdded = Number(row?.date_added ?? row?.added_date ?? row?.dateAdded);
      if (Number.isFinite(dateAdded) && dateAdded > 0) entry.dateAdded = dateAdded;
      out.push(entry);
    }
    return out;
  } catch (error) {
    console.warn(
      "[steam] wishlist fetch failed (treating as empty/private):",
      error instanceof Error ? error.message : error,
    );
    return [];
  }
}

export interface SteamFriendPresence {
  steamId: string;
  personaName?: string;
  avatarUrl?: string;
  personaState: number;
  gameId?: string;
  gameName?: string;
}

/**
 * Friends + presence (`GetFriendList`, relationship=friend, then
 * `GetPlayerSummaries` in batches of ≤100). Returns ALL friends — the
 * renderer filters to those currently playing. A private/unavailable
 * friend list returns `[]`.
 */
export async function fetchSteamFriendsPresence(
  apiKey: string,
  steamId: string,
): Promise<
  Array<{
    steamId: string;
    personaName?: string;
    avatarUrl?: string;
    personaState: number;
    gameId?: string;
    gameName?: string;
  }>
> {
  const key = (apiKey ?? "").trim();
  const id = (steamId ?? "").trim();
  if (!key || !id) return [];

  let friendIds: string[] = [];
  try {
    const url =
      `${API_BASE}/ISteamUser/GetFriendList/v1/?key=${encodeURIComponent(key)}` +
      `&steamid=${encodeURIComponent(id)}&relationship=friend&format=json`;
    const body = await httpJson<{
      friendslist?: { friends?: Array<{ steamid?: string }> };
    }>(url, { timeoutMs: 30_000, retries: 2 });
    friendIds = (body.friendslist?.friends ?? [])
      .map((friend) => (typeof friend?.steamid === "string" ? friend.steamid.trim() : ""))
      .filter((friendId) => /^\d{17}$/.test(friendId));
  } catch (error) {
    console.warn(
      "[steam] friend-list fetch failed (treating as no friends):",
      error instanceof Error ? error.message : error,
    );
    return [];
  }
  if (friendIds.length === 0) return [];

  const byId = new Map<string, SteamPlayerSummary>();
  for (let start = 0; start < friendIds.length; start += 100) {
    const batch = friendIds.slice(start, start + 100);
    try {
      const players = await fetchPlayerSummaries(key, batch);
      for (const player of players) {
        if (player?.steamid) byId.set(player.steamid, player);
      }
    } catch (error) {
      console.warn(
        "[steam] player-summaries batch failed:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  return friendIds.map((friendId) => {
    const player = byId.get(friendId);
    const personaState = Number(player?.personastate);
    const gameId = player?.gameid?.trim();
    return {
      steamId: friendId,
      personaName: player?.personaname || undefined,
      avatarUrl: player?.avatarfull || undefined,
      personaState: Number.isFinite(personaState) ? personaState : 0,
      gameId: gameId ? gameId : undefined,
      gameName: player?.gameextrainfo?.trim() || undefined,
    };
  });
}

/** `STEAM_API_KEY` fallback for owned-games sync when no session is stored. */
export function fallbackSteamApiKey(): string | null {
  const fromSecrets = getSecret("STEAM_API_KEY");
  return fromSecrets && fromSecrets.trim() ? fromSecrets.trim() : null;
}

export interface SteamStoreSearchItem {
  id: number;
  name: string;
  tiny_image?: string;
}

/**
 * Steam store search (`storesearch`). Mirrors `lookup_steam_app_id_for_game`:
 * exact normalized name first, then a token-coverage match where every query
 * word must appear in the candidate name. Returns `null` rather than guessing.
 */
export async function lookupSteamAppId(gameName: string): Promise<number | null> {
  const query = gameName.trim();
  if (!query) return null;

  const url =
    `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}` +
    `&l=en&cc=us`;
  let items: SteamStoreSearchItem[] = [];
  try {
    const response = await httpText(url, { timeoutMs: 15_000, retries: 1 });
    if (!response.ok) return null;
    const parsed = JSON.parse(response.text) as { items?: SteamStoreSearchItem[] };
    items = Array.isArray(parsed.items) ? parsed.items : [];
  } catch (error) {
    console.warn(
      "[steam] appid lookup failed:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
  if (items.length === 0) return null;

  const normalize = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[\u2122\u00ae]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const queryNormalized = normalize(query);
  const queryTokens = queryNormalized.split(" ").filter(Boolean);

  const exact = items.find((item) => normalize(item.name) === queryNormalized);
  if (exact) return exact.id;

  const tokenMatch = items.find((item) => {
    const candidate = normalize(item.name);
    return queryTokens.every((token) => candidate.split(" ").includes(token));
  });
  return tokenMatch ? tokenMatch.id : null;
}

export interface SteamAppDetails {
  name?: string;
  dlc?: number[];
  short_description?: string;
  header_image?: string;
  is_free?: boolean;
  release_date?: { date?: string; coming_soon?: boolean };
  price_overview?: {
    final?: number;
    initial?: number;
    discount_percent?: number;
    final_formatted?: string;
    initial_formatted?: string;
  };
}

/** `store.steampowered.com/api/appdetails` for one appid. */
export async function fetchSteamAppDetails(
  appId: number,
  lang: string,
): Promise<SteamAppDetails | null> {
  const url = `https://store.steampowered.com/api/appdetails?appids=${appId}&l=${encodeURIComponent(
    lang || "en",
  )}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await httpText(url, { timeoutMs: 15_000 });
      if (response.status === 429 || response.status >= 500) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      if (!response.ok) return null;
      const parsed = JSON.parse(response.text) as Record<
        string,
        { success?: boolean; data?: SteamAppDetails }
      >;
      const entry = parsed[String(appId)];
      if (!entry?.success || !entry.data) return null;
      return entry.data;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
  return null;
}
