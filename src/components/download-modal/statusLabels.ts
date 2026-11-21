// Shared vocabulary for the download modal.
//
// The confidence tiers, the "strong enough to show" cutoff and the cache
// wording used to be copy-pasted into ResultRow, DetailPanel, OptionsSection,
// ConfidenceWarning and DownloadModal, so a tweak in one place left the others
// saying something different. Everything that turns a score or a cache probe
// into user-facing words now lives here.
import type { CacheCheckStatus } from "./types";

/** A score at or above this is presented as a confident match. */
export const HIGH_MATCH_SCORE = 0.8;

/** A score at or above this is worth showing without asking. */
export const STRONG_MATCH_SCORE = 0.4;

/** Coarse confidence buckets used by the row, the dossier and the warning. */
export type MatchTier = "high" | "partial" | "low";

export type MatchTierLabelKey =
  | "downloadModal.matchHigh"
  | "downloadModal.matchPartial"
  | "downloadModal.matchPossible";

export const MATCH_TIER_LABEL_KEYS: Record<MatchTier, MatchTierLabelKey> = {
  high: "downloadModal.matchHigh",
  partial: "downloadModal.matchPartial",
  low: "downloadModal.matchPossible",
};

export function matchTier(score: number): MatchTier {
  if (!Number.isFinite(score)) return "low";
  if (score >= HIGH_MATCH_SCORE) return "high";
  if (score >= STRONG_MATCH_SCORE) return "partial";
  return "low";
}

export function matchTierLabelKey(score: number): MatchTierLabelKey {
  return MATCH_TIER_LABEL_KEYS[matchTier(score)];
}

export function isHighConfidence(score: number): boolean {
  return Number.isFinite(score) && score >= HIGH_MATCH_SCORE;
}

/**
 * Result rows at or above the strong cutoff are listed by default. Plugin
 * results are always listed: they carry their own relevance signal and the
 * modal cannot score them the same way.
 */
export function isStrongMatch(match: {
  matchScore: number;
  provider?: string | null;
}): boolean {
  return match.provider === "plugin" || match.matchScore >= STRONG_MATCH_SCORE;
}

export function isWeakMatch(match: {
  matchScore: number;
  provider?: string | null;
}): boolean {
  return !isStrongMatch(match);
}

/** Rounded percentage for the places that still show a raw score. */
export function formatMatchPercent(score: number): string {
  const safe = Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0;
  return `${Math.round(safe * 100)}%`;
}

export type CacheLabelVariant = "long" | "short";

/**
 * Translation key for a cache probe verdict. `long` is the sentence used in
 * the dossier and the options card ("Cached · instant"); `short` is the
 * badge-sized wording on a result row ("Cached").
 */
export function cacheStatusLabelKey(
  status: CacheCheckStatus,
  variant: CacheLabelVariant = "long",
): string {
  if (variant === "short") {
    if (status === "cached") return "downloadModal.rowCacheCached";
    if (status === "uncached") return "downloadModal.rowCacheUncached";
    return "downloadModal.rowCacheChecking";
  }
  if (status === "cached") return "downloadModal.cacheCached";
  if (status === "uncached") return "downloadModal.cacheUncached";
  if (status === "checking") return "downloadModal.cacheChecking";
  return "downloadModal.cacheError";
}
