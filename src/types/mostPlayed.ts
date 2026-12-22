/**
 * Store "Most played" leaderboard contracts shared by the Electron backend and
 * the Store modal. Rankings and player counts come from Steam's official
 * most-played chart; each row carries direct Steam and SteamDB links.
 */

export interface MostPlayedGame {
  /** Chart rank by current concurrent players. */
  rank: number;
  appId: number;
  name: string;
  currentPlayers: number;
  peakPlayers: number;
  /** Steam store metadata used by the Insights tab. */
  isFree: boolean;
  genres: string[];
  releaseYear: number | null;
  headerUrl: string | null;
  capsuleUrl: string | null;
  storeUrl: string;
  steamDbUrl: string;
}

export interface MostPlayedResponse {
  source: "steam";
  /** Unix-ms timestamp when this normalized response was assembled. */
  fetchedAt: number;
  /** Steam's own chart update time, Unix ms, when reported. */
  lastUpdate: number | null;
  games: MostPlayedGame[];
}
