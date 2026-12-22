import {
  COST_PER_HOUR_MIN_HOURS,
  costPerHour,
  gameDisplayName,
  libraryValueStats,
  parsePlayTime,
  resolvePurchaseCost,
  type Game,
  type GameSession,
  type ResolvedPurchaseCost,
} from "../../types/game";
import { filterSessionsToRange, type ActivityRange } from "./range";

export type DistributionBucketKey =
  | "free"
  | "under1"
  | "1to2"
  | "2to5"
  | "5to10"
  | "10plus";

export const DISTRIBUTION_BUCKET_KEYS: readonly DistributionBucketKey[] = [
  "free",
  "under1",
  "1to2",
  "2to5",
  "5to10",
  "10plus",
];

export interface CostCurrencyStats {
  currency: string;
  /** Total purchase cost of priced library games in this currency. */
  spent: number;
  pricedGames: number;
  lifetimeMinutes: number;
  lifetimePerHour: number | null;
  /** Spend on games in this currency that were played inside the range. */
  periodSpent: number;
  periodPricedGames: number;
  periodMinutes: number;
  /** periodSpent divided by hours played in the range (never mixed across currencies). */
  periodPerHour: number | null;
}

export interface MonthlyAddition {
  month: string;
  currency: string;
  spent: number;
  games: number;
}

export interface ValueGame {
  game: Game;
  currency: string;
  spent: number;
  periodMinutes: number;
  lifetimePerHour: number | null;
  periodPerHour: number | null;
}

export interface DistributionBucket {
  key: DistributionBucketKey;
  count: number;
}

export interface CostValueStats {
  byCurrency: CostCurrencyStats[];
  monthlyAdditions: MonthlyAddition[];
  bestValue: { game: Game; perHour: number; currency: string } | null;
  worstValue: { game: Game; perHour: number; currency: string } | null;
  periodBestValue: ValueGame | null;
  periodWorstValue: ValueGame | null;
  periodGames: ValueGame[];
  unpricedCount: number;
  unpricedSample: Array<{ gameId: string; name: string }>;
  pricedCount: number;
  totalGames: number;
  distribution: DistributionBucket[];
  hasPurchaseData: boolean;
}

export interface CostStatsInput {
  sessions: GameSession[];
  games: Game[];
  range: Pick<ActivityRange, "startDate" | "endDate">;
  /** Optional known store prices keyed by display name, same fallback as ActivityValueCard. */
  knownPrices?: Record<string, number>;
  now?: Date;
}

function monthKeyOfDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function resolveGameCost(
  game: Game,
  knownPrices: Record<string, number> | undefined,
): ResolvedPurchaseCost | null {
  const name = gameDisplayName(game) || game.name;
  const known = knownPrices?.[name];
  return resolvePurchaseCost(game, known);
}

function bucketForRate(rate: number): DistributionBucketKey {
  if (rate <= 0) return "free";
  if (rate < 1) return "under1";
  if (rate < 2) return "1to2";
  if (rate < 5) return "2to5";
  if (rate < 10) return "5to10";
  return "10plus";
}

/**
 * Range-aware cost/value aggregates. Currencies are never summed together:
 * library spend, lifetime $/hour and range-scoped $/hour are grouped per
 * currency. Range-scoped $/hour divides the purchase cost of games played in
 * the range by the hours played inside the range — it is a different question
 * from lifetime $/hour and is labelled as such in the panel.
 */
export function buildCostValueStats(input: CostStatsInput): CostValueStats {
  const { sessions, games, range, knownPrices } = input;
  const now = input.now ?? new Date();

  const resolved = new Map<string, ResolvedPurchaseCost>();
  const gamesWithCosts: Game[] = [];
  const pricedGamesById = new Map<string, Game>();
  for (const game of games) {
    const cost = resolveGameCost(game, knownPrices);
    if (cost) {
      const pricedGame: Game = {
        ...game,
        purchaseCost: cost.cost,
        purchaseCurrency: cost.currency,
      };
      resolved.set(game.id, cost);
      pricedGamesById.set(game.id, pricedGame);
      gamesWithCosts.push(pricedGame);
    } else {
      gamesWithCosts.push(game);
    }
  }

  const lifetimeStats = libraryValueStats(gamesWithCosts);
  const periodSessions = filterSessionsToRange(sessions, {
    key: "custom",
    startDate: range.startDate,
    endDate: range.endDate,
  });
  const periodMinutesByGame = new Map<string, number>();
  for (const session of periodSessions) {
    if (!Number.isFinite(session.durationMin) || session.durationMin <= 0) continue;
    periodMinutesByGame.set(
      session.gameId,
      (periodMinutesByGame.get(session.gameId) ?? 0) + session.durationMin,
    );
  }

  const currencyMap = new Map<string, CostCurrencyStats>();
  if (lifetimeStats) {
    for (const group of lifetimeStats.byCurrency) {
      currencyMap.set(group.currency, {
        currency: group.currency,
        spent: group.spent,
        pricedGames: group.priced,
        lifetimeMinutes: group.minutes,
        lifetimePerHour: group.minutes > 0 ? group.avgPerHour : null,
        periodSpent: 0,
        periodPricedGames: 0,
        periodMinutes: 0,
        periodPerHour: null,
      });
    }
  }
  for (const game of games) {
    const cost = resolved.get(game.id);
    if (!cost) continue;
    const group = currencyMap.get(cost.currency);
    if (!group) continue;
    const minutes = periodMinutesByGame.get(game.id) ?? 0;
    if (minutes > 0) {
      group.periodSpent += cost.cost;
      group.periodPricedGames += 1;
      group.periodMinutes += minutes;
    }
  }
  for (const group of currencyMap.values()) {
    group.periodSpent = Math.round(group.periodSpent * 100) / 100;
    group.periodMinutes = Math.round(group.periodMinutes);
    group.periodPerHour =
      group.periodMinutes > 0 ? group.periodSpent / (group.periodMinutes / 60) : null;
  }

  const byCurrency = [...currencyMap.values()].sort((a, b) => b.spent - a.spent);

  // Monthly library additions based on `addedAt` (not a payment ledger).
  const additionsMap = new Map<string, MonthlyAddition>();
  const earliestMonthMs = new Date(now.getFullYear(), now.getMonth() - 11, 1).getTime();
  const nextMonthMs = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  for (const game of games) {
    const cost = resolved.get(game.id);
    if (!cost) continue;
    const addedAt = game.addedAt;
    if (typeof addedAt !== "number" || !Number.isFinite(addedAt) || addedAt <= 0) continue;
    if (addedAt < earliestMonthMs || addedAt >= nextMonthMs) continue;
    const addedDate = new Date(addedAt);
    if (Number.isNaN(addedDate.getTime())) continue;
    const month = monthKeyOfDate(addedDate);
    const key = `${month}\u0000${cost.currency}`;
    const existing = additionsMap.get(key);
    if (existing) {
      existing.spent = Math.round((existing.spent + cost.cost) * 100) / 100;
      existing.games += 1;
    } else {
      additionsMap.set(key, {
        month,
        currency: cost.currency,
        spent: Math.round(cost.cost * 100) / 100,
        games: 1,
      });
    }
  }
  const monthlyAdditions = [...additionsMap.values()].sort((a, b) => {
    if (a.month !== b.month) return b.month.localeCompare(a.month);
    if (a.spent !== b.spent) return b.spent - a.spent;
    return a.currency.localeCompare(b.currency);
  });

  // Per-game value for games played in the range.
  const periodGames: ValueGame[] = [];
  for (const game of games) {
    const cost = resolved.get(game.id);
    if (!cost) continue;
    const periodMinutes = periodMinutesByGame.get(game.id) ?? 0;
    if (periodMinutes <= 0) continue;
    const gameWithCost: Game = pricedGamesById.get(game.id) ?? {
      ...game,
      purchaseCost: cost.cost,
      purchaseCurrency: cost.currency,
    };
    periodGames.push({
      game: gameWithCost,
      currency: cost.currency,
      spent: cost.cost,
      periodMinutes: Math.round(periodMinutes),
      lifetimePerHour: costPerHour(gameWithCost),
      periodPerHour: periodMinutes > 0 ? cost.cost / (periodMinutes / 60) : null,
    });
  }
  periodGames.sort((a, b) => {
    if (a.periodMinutes !== b.periodMinutes) return b.periodMinutes - a.periodMinutes;
    return gameDisplayName(a.game).localeCompare(gameDisplayName(b.game));
  });

  const minMinutes = COST_PER_HOUR_MIN_HOURS * 60;
  let periodBestValue: ValueGame | null = null;
  let periodWorstValue: ValueGame | null = null;
  for (const entry of periodGames) {
    if (entry.periodPerHour === null || entry.periodMinutes < minMinutes) continue;
    if (!periodBestValue || entry.periodPerHour < (periodBestValue.periodPerHour ?? Infinity)) {
      periodBestValue = entry;
    }
    if (!periodWorstValue || entry.periodPerHour > (periodWorstValue.periodPerHour ?? -Infinity)) {
      periodWorstValue = entry;
    }
  }

  const distribution: DistributionBucket[] = DISTRIBUTION_BUCKET_KEYS.map((key) => ({
    key,
    count: 0,
  }));
  const bucketCounts = new Map<DistributionBucketKey, number>();
  for (const game of gamesWithCosts) {
    const rate = costPerHour(game);
    if (rate === null) continue;
    const key = bucketForRate(rate);
    bucketCounts.set(key, (bucketCounts.get(key) ?? 0) + 1);
  }
  for (const bucket of distribution) {
    bucket.count = bucketCounts.get(bucket.key) ?? 0;
  }

  const unpricedGames = games
    .filter((game) => !resolved.has(game.id))
    .map((game) => ({ gameId: game.id, name: gameDisplayName(game) || game.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const best = lifetimeStats?.bestValue ?? null;
  const worst = lifetimeStats?.worstValue ?? null;
  return {
    byCurrency,
    monthlyAdditions,
    bestValue: best
      ? {
          game: best.game,
          perHour: best.perHour,
          currency: (best.game.purchaseCurrency || "USD").toUpperCase(),
        }
      : null,
    worstValue: worst
      ? {
          game: worst.game,
          perHour: worst.perHour,
          currency: (worst.game.purchaseCurrency || "USD").toUpperCase(),
        }
      : null,
    periodBestValue,
    periodWorstValue,
    periodGames,
    unpricedCount: unpricedGames.length,
    unpricedSample: unpricedGames.slice(0, 5),
    pricedCount: games.length - unpricedGames.length,
    totalGames: games.length,
    distribution,
    hasPurchaseData: byCurrency.length > 0,
  };
}

/** Convenience helper: lifetime playtime for a game, matching `libraryValueStats`. */
export function gameLifetimeMinutes(game: Pick<Game, "playTime">): number {
  return parsePlayTime(game.playTime || "0h");
}

/** Format a bucket key for a currency-free count label (used by the panel). */
export function distributionBucketKeyLabel(key: DistributionBucketKey): string {
  switch (key) {
    case "free":
      return "activityCost.bucket.free";
    case "under1":
      return "activityCost.bucket.under1";
    case "1to2":
      return "activityCost.bucket.1to2";
    case "2to5":
      return "activityCost.bucket.2to5";
    case "5to10":
      return "activityCost.bucket.5to10";
    default:
      return "activityCost.bucket.10plus";
  }
}
