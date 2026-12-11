import { useMemo } from "react";
import type { Game, ProtonDBTier, SizeUnit } from "../../types/game";
import { formatDateTime } from "../../utils/localeFormat";
import { useGameUpdateCheck } from "../../hooks/useGameUpdateCheck";
import { formatVersionDetectionDetail, resolveGameVersionDisplay } from "./InfoKpiCard";
import { useEmulatorName } from "./useEmulatorName";
import { useGameAchievementSummary } from "../achievements/useAchievementSummary";
import {
  costPerHour,
  formatCost,
  formatSize,
  parsePlayTime,
  resolvePurchaseCost,
} from "../../types/game";
import { useSteamGameStats } from "../../hooks/useSteamGameStats";
import { useLanguage } from "../../context/LanguageContext";
import { useSettings } from "../../context/SettingsContext";
import type { StatBandItem } from "../ui/StatBand";
import {
  IconClock,
  IconHardDrive,
  IconShield,
  IconCalendar,
  IconTag,
  IconPlatform,
  IconDlc,
} from "./icons";
import QuickReceptionCard from "./QuickReceptionCard";
import QuickStatCard from "./QuickStatCard";

interface GameQuickStatsBarProps {
  game: Game;
  steamAppId?: number | null;
  sizeUnit: SizeUnit;
  isStoreMode?: boolean;
  /** Open the edit dialog on the Details tab (used by the empty value
   *  metric so "Set cost" actually takes the user to the field). */
  onSetCost?: () => void;
  /** Real fetched ProtonDB tier (resolved by GamePage's compat summary);
   *  null/undefined hides the compatibility tile instead of faking it. */
  protonTier?: ProtonDBTier | null;
  /** Owned/total DLC counts from the page-level DLC fetch, when known. */
  dlcSummary?: { owned: number; total: number } | null;
}

function protonTone(tier: ProtonDBTier): "success" | "warning" | "danger" | "default" {
  switch (tier) {
    case "platinum":
    case "gold":
      return "success";
    case "silver":
      return "default";
    case "bronze":
      return "warning";
    case "borked":
      return "danger";
    default:
      return "default";
  }
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

function formatRelativeTime(
  timestamp: number | undefined,
  neverText: string,
  t: Translate
): string {
  if (!timestamp || timestamp <= 0) return neverText;
  const diffMs = Date.now() - timestamp;
  if (diffMs < 0) return t("game.quickStats.justNow");

  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffDays === 0) {
    if (diffHours === 0) {
      if (diffMin <= 1) return t("game.quickStats.justNow");
      return t("game.quickStats.minutesAgo", { n: diffMin });
    }
    return t("game.quickStats.hoursAgo", { n: diffHours });
  }
  if (diffDays === 1) return t("game.quickStats.yesterday");
  if (diffDays < 30) return t("game.quickStats.daysAgo", { n: diffDays });
  if (diffDays < 365) {
    const months = Math.floor(diffDays / 30);
    return t("game.quickStats.monthsAgo", { n: months });
  }
  const years = Math.floor(diffDays / 365);
  return t("game.quickStats.yearsAgo", { n: years });
}

/** "50.5 GiB" / "0.02 EUR" → a figure plus its caption-sized unit. */
function splitFigure(text: string): { value: string; unit?: string } {
  const space = text.lastIndexOf(" ");
  if (space <= 0) return { value: text };
  return { value: text.slice(0, space), unit: text.slice(space + 1) };
}

/**
 * GameQuickStatsBar — the game overview's quick metrics.
 *
 * The reception headline leads a centred row of cards; each remaining
 * metric becomes a matching card so the row can centre itself and wrap
 * cleanly instead of stretching edge to edge.
 */
export default function GameQuickStatsBar({
  game,
  steamAppId: steamAppIdProp,
  sizeUnit,
  isStoreMode = false,
  onSetCost,
  protonTier,
  dlcSummary,
}: GameQuickStatsBarProps) {
  const { t, language } = useLanguage();
  const { showDeckVerified } = useSettings();
  const effectiveSteamAppId = steamAppIdProp !== undefined ? steamAppIdProp : game.steamAppId;
  const { data: steamStats } = useSteamGameStats(effectiveSteamAppId ?? undefined);
  const gameUpdate = useGameUpdateCheck(game);
  const { displayVersion, latestVersion, updateAvailable, source: versionSource, checkedAt: versionCheckedAt } =
    resolveGameVersionDisplay(game, gameUpdate.installedVersion, gameUpdate.latestVersion, gameUpdate.status, {
      source: gameUpdate.source,
      kind: gameUpdate.kind,
      confidence: gameUpdate.confidence,
      checkedAt: gameUpdate.checkedAt,
    });
  const emulatorName = useEmulatorName(game.emulatorId);
  // Shared achievement summary (Worker B's hook): percent + counts +
  // source + last-synced + resync. Store mode has no library id to sync.
  const achievementSummary = useGameAchievementSummary(game.id);

  // 1. Reception stats
  const ratingScore = game.igdbRating || game.criticRating || null;
  const steamReviews = steamStats?.reviews;
  const steamPositivePercent =
    steamReviews && steamReviews.totalReviews > 0
      ? Math.round((steamReviews.totalPositive / steamReviews.totalReviews) * 100)
      : null;

  // 2. Time to beat & playtime progress
  const ttb = game.timeToBeat;
  const storySeconds = ttb?.normally || ttb?.hastily || 0;
  const storyHours = storySeconds > 0 ? Math.round(storySeconds / 3600) : null;
  const completionistSeconds = ttb?.completely || 0;
  const completionistHours = completionistSeconds > 0 ? Math.round(completionistSeconds / 3600) : null;

  // Cost/playtime derivations, memoized on the game record (the helpers
  // read purchaseCost/purchaseCurrency/playTime). The page's narrow
  // per-game subscription keeps the record identity stable across
  // unrelated re-renders; unmemoized, resolvePurchaseCost's fresh object
  // identity per render defeated the items memo below on every one.
  const { resolvedCost, valuePerHour, currentHours } = useMemo(() => {
    const resolved = resolvePurchaseCost(game);
    return {
      resolvedCost: resolved,
      valuePerHour:
        resolved != null
          ? costPerHour({
              purchaseCost: resolved.cost,
              purchaseCurrency: resolved.currency,
              playTime: game.playTime,
            })
          : null,
      currentHours: Math.round((parsePlayTime(game.playTime || "0h") / 60) * 10) / 10,
    };
  }, [game]);

  const storyProgressPercent =
    storyHours && storyHours > 0 ? Math.min(100, Math.round((currentHours / storyHours) * 100)) : null;

  // 3. Storage
  const sizeValue = game.sizeBytes ?? null;
  const formattedSize = sizeValue != null ? formatSize(sizeValue, sizeUnit) : null;

  // 3b. Value for money — the rate only ever uses a cost the user saved.
  // A store price is not what this copy cost them, and guessing it (then
  // persisting the guess) would make a later real price impossible to
  // distinguish. Playtime still has to clear the noise threshold or the
  // helper returns null. (resolvedCost/valuePerHour are derived in the
  // memoized block above.)

  // 4. Last played
  const lastPlayedRelative = useMemo(() => {
    return formatRelativeTime(game.lastPlayed, t("game.quickStats.neverPlayed"), t);
  }, [game.lastPlayed, t]);

  const items = useMemo<StatBandItem[]>(() => {
    const next: StatBandItem[] = [];
    const sizeFigure = formattedSize ? splitFigure(formattedSize) : null;

    if (storyHours != null || completionistHours != null) {
      next.push({
        id: "timeToBeat",
        label: t("game.quickStats.timeToBeat"),
        icon: <IconClock size={14} />,
        value: storyHours ?? completionistHours,
        unit: "h",
        detail:
          storyProgressPercent != null
            ? `${storyProgressPercent}% ${t("game.quickStats.story").toLowerCase()}`
            : storyHours != null && completionistHours != null
              ? `${t("game.quickStats.completionist")} ${completionistHours}h`
              : storyHours != null
                ? t("game.quickStats.story")
                : t("game.quickStats.completionist"),
        progress: storyProgressPercent ?? undefined,
        hint:
          storyProgressPercent != null
            ? `${storyProgressPercent}% completed`
            : undefined,
      });
    }

    if (sizeFigure) {
      next.push({
        id: "storage",
        label: t("game.quickStats.storage"),
        icon: <IconHardDrive size={14} />,
        value: sizeFigure.value,
        unit: sizeFigure.unit,
        detail: game.installed ? t("filter.installed") : undefined,
      });
    }

    if (!isStoreMode) {
      const noCost = resolvedCost == null;
      const noRate = valuePerHour == null;
      const valueText = noCost
        ? t("game.quickStats.setCost")
        : noRate
          ? formatCost(resolvedCost.cost, resolvedCost.currency)
          : formatCost(valuePerHour, resolvedCost.currency);
      const valueFigure = noCost ? { value: valueText } : splitFigure(valueText);
      next.push({
        id: "value",
        label: t("game.quickStats.valueShort"),
        icon: <IconTag size={14} />,
        value: valueFigure.value,
        unit: valueFigure.unit,
        detail: noCost || noRate ? undefined : t("game.quickStats.perHour"),
        hint: noCost
          ? t("game.quickStats.setCostHint")
          : noRate
            ? t("game.quickStats.needPlaytime")
            : undefined,
        onClick: noCost ? onSetCost : undefined,
      });
    }

    // Compatibility: the REAL fetched ProtonDB tier when known — never an
    // unconditional "Deck Verified" claim. No tier known → no tile (the
    // full ProtonDB card in the rail carries the detailed report).
    if (!isStoreMode && showDeckVerified && protonTier) {
      next.push({
        id: "compatibility",
        label: t("game.quickStats.compatibility"),
        icon: <IconShield size={14} />,
        tone: protonTone(protonTier),
        value: t(`protondb.tier.${protonTier}`),
      });
    }

    if (!isStoreMode && displayVersion) {
      const versionDetail = formatVersionDetectionDetail({
        source: versionSource,
        checkedAt: versionCheckedAt,
        language,
        t,
      });
      next.push({
        id: "version",
        label: t("info.version"),
        icon: <IconTag size={14} />,
        tone: updateAvailable ? "warning" : "default",
        value: displayVersion,
        detail:
          updateAvailable && latestVersion
            ? `Update → ${latestVersion}${versionDetail ? ` · ${versionDetail}` : ""}`
            : (versionDetail ?? undefined),
        hint: [
          updateAvailable && latestVersion ? `Update available: v${latestVersion}` : null,
          versionDetail,
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
      });
    }

    if (!isStoreMode && game.emulatorId) {
      const romBits = [
        game.romRegion,
        game.romLanguage,
        game.romDisc != null ? `Disc ${game.romDisc}` : undefined,
      ].filter((v): v is string => !!v);
      next.push({
        id: "emulator",
        label: "Emulator",
        icon: <IconPlatform size={14} />,
        value: emulatorName ?? "Emulator",
        detail: romBits.length > 0 ? romBits.join(" · ") : undefined,
      });
    }

    if (!isStoreMode && dlcSummary && dlcSummary.total > 0) {
      next.push({
        id: "dlc",
        label: t("dlc.cardTitle"),
        icon: <IconDlc size={14} />,
        value: String(dlcSummary.owned),
        unit: `/ ${dlcSummary.total}`,
        detail: t("dlc.owned"),
      });
    }

    if (
      !isStoreMode &&
      achievementSummary &&
      achievementSummary.total != null &&
      achievementSummary.total > 0 &&
      achievementSummary.percent != null
    ) {
      const lastSynced = achievementSummary.lastSyncedAt
        ? formatDateTime(new Date(achievementSummary.lastSyncedAt), language)
        : null;
      next.push({
        id: "achievements",
        label: t("nav.achievements"),
        icon: <IconShield size={14} />,
        tone: "accent",
        value: `${achievementSummary.percent}%`,
        detail: `${achievementSummary.unlocked ?? 0}/${achievementSummary.total}${
          achievementSummary.source ? ` · ${achievementSummary.source}` : ""
        }`,
        hint: [
          achievementSummary.source ? `Source: ${achievementSummary.source}` : null,
          lastSynced ? `Synced ${lastSynced}` : null,
          "Click to resync",
        ]
          .filter(Boolean)
          .join(" · "),
        onClick: () => void achievementSummary.resync?.(),
      });
    }

    if (!isStoreMode) {
      next.push({
        id: "lastPlayed",
        label: t("game.quickStats.lastPlayed"),
        icon: <IconCalendar size={14} />,
        value: lastPlayedRelative,
        detail:
          currentHours > 0
            ? `${currentHours}h ${t("hero.playTime").toLowerCase()}`
            : undefined,
        hint: game.lastPlayed
          ? formatDateTime(new Date(game.lastPlayed), language)
          : undefined,
      });
    }

    return next;
  }, [
    storyHours,
    completionistHours,
    storyProgressPercent,
    formattedSize,
    game.installed,
    game.emulatorId,
    game.romRegion,
    game.romLanguage,
    game.romDisc,
    game.lastPlayed,
    resolvedCost,
    valuePerHour,
    isStoreMode,
    showDeckVerified,
    protonTier,
    displayVersion,
    latestVersion,
    updateAvailable,
    versionSource,
    versionCheckedAt,
    emulatorName,
    dlcSummary,
    achievementSummary,
    language,
    lastPlayedRelative,
    currentHours,
    onSetCost,
    t,
  ]);

  const ratingLabel =
    ratingScore == null
      ? null
      : game.igdbRating != null
        ? t("ratings.igdb")
        : t("ratings.critics");
  const ratingMeta =
    ratingScore == null
      ? null
      : game.igdbRating != null
        ? t("ratings.igdbCommunity")
        : t("ratings.critics");
  const hasReception = ratingScore != null || steamPositivePercent != null;

  if (items.length === 0 && !hasReception) return null;

  return (
    <div
      className="game-quick-stats-row"
      role="group"
      aria-label={t("game.quickStats.aria")}
    >
      {hasReception && (
        <QuickReceptionCard
          rating={ratingScore}
          ratingLabel={ratingLabel}
          ratingMeta={ratingMeta}
          steam={steamReviews ?? null}
        />
      )}

      {items.map((item) => (
        <QuickStatCard key={item.id} item={item} />
      ))}
    </div>
  );
}
