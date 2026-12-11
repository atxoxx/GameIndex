import { useEffect, useState } from "react";
import { deferToIdle } from "../utils/idle";
import {
  loadFriendsCached,
  loadSessionsCached,
  isAppBlacklisted,
  safeCurrentlyPlaying,
  type Friend,
  type GameSession,
} from "../pages/friendsStorage";

/**
 * useFriendsPlaying
 *
 * Derives "friends currently in this game" for a hero surface. Two
 * signals are combined:
 *   1. `friend.currentlyPlaying` === game name (live "now playing")
 *   2. Active `GameSession`s whose game matches (co-op / scheduled)
 *
 * Matching is normalized (case-insensitive, collapsed whitespace) so
 * IGDB/Steam name variants still line up with a friend's free-text
 * `currentlyPlaying` string. The localStorage reads are raw-value memoized in
 * `friendsStorage` (see `loadFriendsCached` / `loadSessionsCached`), so mounting
 * a hero on every game page does not re-parse the friends/session documents.
 */

function normalizeName(s?: string | null): string {
  return (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

export interface FriendsPlayingResult {
  /** Friends whose live status names this game. */
  playingNow: Friend[];
  /** Active sessions for this game (not tombstoned). */
  sessions: GameSession[];
  /** Unique avatars to render (playing-now first, then session hosts). */
  avatars: { src: string; name: string }[];
  /** Total distinct people surfaced. */
  count: number;
}

const EMPTY_RESULT: FriendsPlayingResult = {
  playingNow: [],
  sessions: [],
  avatars: [],
  count: 0,
};

function computeFriendsPlaying(
  gameName?: string,
  gameId?: string | number
): FriendsPlayingResult {
    const target = normalizeName(gameName);
    if (!target) {
      return { playingNow: [], sessions: [], avatars: [], count: 0 };
    }

    const friends = loadFriendsCached();
    const playingNow = friends.filter(
      (f) => !f.blocked && normalizeName(safeCurrentlyPlaying(f.currentlyPlaying)) === target
    );

    // An absent/empty gameId must match on name only: comparing against ""
    // would let any session with an empty gameId count for every game.
    const wantedId = gameId == null || String(gameId) === "" ? null : String(gameId);
    const sessions = loadSessionsCached().filter(
      (s) =>
        !s.deleted &&
        !isAppBlacklisted(s.gameName, s.gameId) &&
        ((wantedId !== null && s.gameId === wantedId) ||
          normalizeName(s.gameName) === target)
    );

    const seen = new Set<string>();
    const avatars: { src: string; name: string }[] = [];
    for (const f of playingNow) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      avatars.push({ src: f.avatar, name: f.name });
    }
    for (const s of sessions) {
      for (const p of s.participants ?? []) {
        if (seen.has(p.name)) continue;
        seen.add(p.name);
        avatars.push({ src: "", name: p.name });
      }
    }

    return {
      playingNow,
      sessions,
      avatars,
      count: avatars.length,
    };
}

export function useFriendsPlaying(
  gameName?: string,
  gameId?: string | number
): FriendsPlayingResult {
  const [result, setResult] = useState<FriendsPlayingResult>(EMPTY_RESULT);

  // The friends/session documents are unbounded localStorage payloads and
  // their first parse of a session used to run inside the hero's render —
  // on a cold first game open that blocked first paint. The strip is
  // decorative, so resolve it in the first idle slice after paint instead;
  // the raw-value memo in friendsStorage makes repeat mounts cheap.
  useEffect(() => {
    if (!normalizeName(gameName)) {
      setResult(EMPTY_RESULT);
      return;
    }
    // Clear the previous game's result up front; otherwise a reused strip
    // keeps showing the old game's friends until the idle task lands.
    setResult(EMPTY_RESULT);
    let cancelled = false;
    const cancel = deferToIdle(() => {
      if (!cancelled) setResult(computeFriendsPlaying(gameName, gameId));
    }, 3_000);
    return () => {
      cancelled = true;
      cancel();
    };
  }, [gameName, gameId]);

  return result;
}
