import { normalizeName } from "../../../hooks/useLibraryIndex";
import type { Clip } from "../../../types/reels";
import type { MediaFile, ScreenshotGroup } from "../statsTypes";

/** The library game a Gallery view should be scoped to. */
export interface GameCaptureScope {
  gameId: string;
  gameName: string;
  displayName?: string;
  steamAppId?: number | null;
}

function namesFor(scope: GameCaptureScope): Set<string> {
  return new Set(
    [scope.gameName, scope.displayName]
      .filter((value): value is string => Boolean(value?.trim()))
      .map((value) => normalizeName(value)),
  );
}

/** Steam groups match by app id; system/custom folders match by name. */
export function captureGroupMatchesScope(
  group: ScreenshotGroup,
  scope: GameCaptureScope,
): boolean {
  if (scope.steamAppId != null && group.appId === scope.steamAppId) return true;
  if (group.gameId === scope.gameId) return true;
  return namesFor(scope).has(normalizeName(group.gameName));
}

export function clipMatchesScope(clip: Clip, scope: GameCaptureScope): boolean {
  if (clip.gameId === scope.gameId) return true;
  return Boolean(clip.gameName) && namesFor(scope).has(normalizeName(clip.gameName!));
}

/** Clips use Unix milliseconds; the gallery filters on Unix seconds. */
export function clipToMedia(clip: Clip): MediaFile {
  const stamp = clip.createdAt || clip.addedAt;
  return {
    path: clip.path,
    modifiedAt: Number.isFinite(stamp) ? Math.floor(stamp / 1000) : 0,
  };
}
