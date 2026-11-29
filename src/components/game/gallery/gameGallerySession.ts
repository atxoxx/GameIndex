const SESSION_KEY = "gamelib.gameGallery.seenGames";

function readSeen(): string[] {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  } catch {
    return [];
  }
}

/** True once this game has shown the Gallery tab in this app session. */
export function hasSeenGameGallery(gameId: string): boolean {
  return readSeen().includes(gameId);
}

/**
 * Remember a detected game for the rest of the app session. sessionStorage is
 * per renderer window and is cleared when the app exits, matching the rule
 * that the tab stays put after its last capture is deleted.
 */
export function markGameGallerySeen(gameId: string): void {
  try {
    const seen = readSeen();
    if (seen.includes(gameId)) return;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify([...seen, gameId]));
  } catch {
    /* storage unavailable: visibility still follows detection */
  }
}
