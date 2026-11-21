/**
 * Neutral contracts shared across features.
 *
 * Save detection needs to know which Wine/Proton prefixes a game *might* use,
 * but it must not import the compatibility launcher (that import recreated the
 * `launch <-> compatibility` coupling). This module owns the narrow contract:
 * a pure candidate builder plus a provider slot the compatibility feature
 * fills in at boot. Consumers import only this file.
 */
import path from "node:path";

export interface PrefixCandidateSource {
  customWinePrefix?: string | null;
  defaultPrefix?: string | null;
  defaultPrefixBaseDir?: string | null;
  /** Resolver for the platform's default prefix base (injected by the owner). */
  defaultBase: () => string;
}

/**
 * Ordered, de-duplicated prefix folders: per-game override, global default,
 * then the generated `<base>/<gameId>` folder.
 */
export function prefixCandidatesFor(
  gameId: string,
  source: PrefixCandidateSource,
): string[] {
  const candidates: string[] = [];
  const add = (value: string | null | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  add(source.customWinePrefix);
  add(source.defaultPrefix);
  const base = source.defaultPrefixBaseDir?.trim() || source.defaultBase();
  add(path.join(base, gameId));
  return candidates;
}

export type PrefixCandidateProvider = (gameId: string) => string[];

let provider: PrefixCandidateProvider | null = null;

/** Called by the compatibility feature to supply the real implementation. */
export function setCompatPrefixProvider(next: PrefixCandidateProvider): void {
  provider = next;
}

/**
 * Prefix folders for save detection. Returns an empty list until the
 * compatibility feature has registered its provider (e.g. in unit tests).
 */
export function compatibilityPrefixCandidates(gameId: string): string[] {
  return provider ? provider(gameId) : [];
}
