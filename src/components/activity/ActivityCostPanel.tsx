import { useMemo, useState } from "react";
import { Coins, Gamepad2, Info, Library, TrendingDown, TrendingUp } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type { Game, GameSession } from "../../types/game";
import { formatCost, formatPlayTime, gameDisplayName } from "../../types/game";
import {
  DISTRIBUTION_BUCKET_KEYS,
  buildCostValueStats,
  distributionBucketKeyLabel,
  type ValueGame,
} from "../../utils/activity/cost";
import { Panel } from "../ui";
import "./activity-extras.css";

export interface ActivityCostPanelProps {
  sessions: GameSession[];
  games: Game[];
  range: { startDate: string; endDate: string };
  /** Optional known store prices keyed by display name (same fallback as ActivityValueCard). */
  knownPrices?: Record<string, number>;
  onOpenGame?: (gameId: string) => void;
}

type CostTab = "summary" | "games" | "additions";

function formatMonthLabel(monthKey: string, language: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  if (!year || !month) return monthKey;
  return new Date(year, month - 1, 1).toLocaleDateString(language, {
    month: "short",
    year: "numeric",
  });
}

function ValueGameRow({
  entry,
  onOpenGame,
  showPeriodRate,
}: {
  entry: ValueGame;
  onOpenGame?: (gameId: string) => void;
  showPeriodRate: boolean;
}) {
  const { t } = useLanguage();
  const name = gameDisplayName(entry.game);
  const rate = showPeriodRate ? entry.periodPerHour : entry.lifetimePerHour;
  return (
    <tr>
      <td className="activity-cost-table__game">
        {onOpenGame ? (
          <button type="button" className="activity-cost-link" onClick={() => onOpenGame(entry.game.id)}>
            {name}
          </button>
        ) : (
          name
        )}
      </td>
      <td>{formatCost(entry.spent, entry.currency)}</td>
      <td>{formatPlayTime(entry.periodMinutes)}</td>
      <td>{rate !== null ? `${formatCost(rate, entry.currency)}/${t("activityCost.hourShort")}` : "—"}</td>
      <td>
        {entry.lifetimePerHour !== null
          ? `${formatCost(entry.lifetimePerHour, entry.currency)}/${t("activityCost.hourShort")}`
          : "—"}
      </td>
    </tr>
  );
}

/**
 * Cost/value panel: library spend grouped by currency, lifetime vs range
 * cost-per-hour, best/worst value games, value distribution and monthly
 * library additions (derived from `addedAt`, not a payment ledger).
 */
export function ActivityCostPanel({
  sessions,
  games,
  range,
  knownPrices,
  onOpenGame,
}: ActivityCostPanelProps) {
  const { t, language } = useLanguage();
  const [tab, setTab] = useState<CostTab>("summary");
  const [visibleGames, setVisibleGames] = useState(25);

  const { startDate, endDate } = range;

  const stats = useMemo(
    () =>
      buildCostValueStats({
        sessions,
        games,
        range: { startDate, endDate },
        knownPrices,
      }),
    [sessions, games, startDate, endDate, knownPrices],
  );

  const { distributionMax, ratedGames } = useMemo(() => {
    let max = 0;
    let sum = 0;
    for (const bucket of stats.distribution) {
      if (bucket.count > max) max = bucket.count;
      sum += bucket.count;
    }
    return { distributionMax: max, ratedGames: sum };
  }, [stats.distribution]);
  const groupedAdditions = useMemo(() => {
    const map = new Map<string, typeof stats.monthlyAdditions>();
    for (const entry of stats.monthlyAdditions) {
      const list = map.get(entry.month) ?? [];
      list.push(entry);
      map.set(entry.month, list);
    }
    return [...map.entries()];
  }, [stats.monthlyAdditions]);

  const tabs: Array<{ id: CostTab; label: string; icon: React.ReactNode }> = [
    { id: "summary", label: t("activityCost.tab.summary"), icon: <Coins size={13} aria-hidden="true" /> },
    { id: "games", label: t("activityCost.tab.games"), icon: <Gamepad2 size={13} aria-hidden="true" /> },
    { id: "additions", label: t("activityCost.tab.additions"), icon: <Library size={13} aria-hidden="true" /> },
  ];

  const renderValueSpotlight = (
    title: string,
    entry: { game: Game; perHour: number; currency: string } | null,
    tone: "best" | "worst",
  ) => (
    <div className={`activity-cost-spotlight activity-cost-spotlight--${tone}`}>
      <span className="activity-cost-spotlight__label">
        {tone === "best" ? (
          <TrendingDown size={13} aria-hidden="true" />
        ) : (
          <TrendingUp size={13} aria-hidden="true" />
        )}
        {title}
      </span>
      {entry ? (
        <>
          {onOpenGame ? (
            <button
              type="button"
              className="activity-cost-link activity-cost-spotlight__value"
              onClick={() => onOpenGame(entry.game.id)}
            >
              {gameDisplayName(entry.game)}
            </button>
          ) : (
            <span className="activity-cost-spotlight__value">{gameDisplayName(entry.game)}</span>
          )}
          <span className="activity-cost-spotlight__hint">
            {formatCost(entry.perHour, entry.currency)}/{t("activityCost.hourShort")} ·{" "}
            {t("activityCost.lifetimeValueHint")}
          </span>
        </>
      ) : (
        <span className="activity-cost-spotlight__hint">{t("activityCost.notEnoughData")}</span>
      )}
    </div>
  );

  return (
    <Panel
      className="activity-cost-panel"
      eyebrow={t("activityCost.eyebrow")}
      heading={t("activityCost.title")}
      icon={<Coins size={15} />}
    >
      {!stats.hasPurchaseData ? (
        <div className="activity-cost-empty">
          <span className="activity-cost-empty__icon" aria-hidden="true">
            <Coins size={22} />
          </span>
          <h3 className="activity-cost-empty__title">{t("activityCost.noData.title")}</h3>
          <p className="activity-cost-empty__hint">{t("activityCost.noData.hint")}</p>
          {stats.unpricedCount > 0 && (
            <p className="activity-cost-empty__sample">
              {t("activityCost.noData.unpricedCount", {
                count: stats.unpricedCount,
                total: stats.totalGames,
              })}
            </p>
          )}
        </div>
      ) : (
        <div className="activity-cost-body">
          <div className="activity-cost-tabs" role="tablist" aria-label={t("activityCost.tabsLabel")}>
            {tabs.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`activity-cost-tab-${entry.id}`}
                aria-selected={tab === entry.id}
                aria-controls={`activity-cost-panel-${entry.id}`}
                className={`activity-cost-tab${tab === entry.id ? " is-active" : ""}`}
                onClick={() => setTab(entry.id)}
              >
                {entry.icon}
                {entry.label}
              </button>
            ))}
          </div>

          {tab === "summary" && (
            <div
              className="activity-cost-tabpanel"
              role="tabpanel"
              id="activity-cost-panel-summary"
              aria-labelledby="activity-cost-tab-summary"
            >
              <div className="activity-cost-currencies">
                {stats.byCurrency.map((group) => (
                  <article key={group.currency} className="activity-cost-currency">
                    <header className="activity-cost-currency__head">
                      <span className="activity-cost-currency__currency">{group.currency}</span>
                      <span className="activity-cost-currency__spent">
                        {formatCost(group.spent, group.currency)}
                      </span>
                    </header>
                    <dl className="activity-cost-currency__stats">
                      <div>
                        <dt>{t("activityCost.lifetimePerHour")}</dt>
                        <dd>
                          {group.lifetimePerHour !== null
                            ? `${formatCost(group.lifetimePerHour, group.currency)}/${t("activityCost.hourShort")}`
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("activityCost.rangePerHour")}</dt>
                        <dd>
                          {group.periodPerHour !== null
                            ? `${formatCost(group.periodPerHour, group.currency)}/${t("activityCost.hourShort")}`
                            : "—"}
                        </dd>
                      </div>
                      <div>
                        <dt>{t("activityCost.pricedGames")}</dt>
                        <dd>{group.pricedGames}</dd>
                      </div>
                      <div>
                        <dt>{t("activityCost.rangeMinutes")}</dt>
                        <dd>{formatPlayTime(group.periodMinutes)}</dd>
                      </div>
                    </dl>
                    <p className="activity-cost-currency__hint">
                      {t("activityCost.rangePerHourHint", {
                        games: group.periodPricedGames,
                        minutes: formatPlayTime(group.periodMinutes),
                      })}
                    </p>
                  </article>
                ))}
              </div>

              <div className="activity-cost-spotlights">
                {renderValueSpotlight(t("activityCost.bestValue"), stats.bestValue, "best")}
                {renderValueSpotlight(t("activityCost.worstValue"), stats.worstValue, "worst")}
              </div>

              <div className="activity-cost-section">
                <header className="activity-cost-section__head">
                  <h3 className="activity-cost-section__title">{t("activityCost.distribution.title")}</h3>
                  <span className="activity-cost-section__hint">
                    {t("activityCost.distribution.hint")}
                  </span>
                </header>
                <div className="activity-cost-distribution">
                  {DISTRIBUTION_BUCKET_KEYS.map((key) => {
                    const bucket = stats.distribution.find((entry) => entry.key === key);
                    const count = bucket?.count ?? 0;
                    const width = distributionMax > 0 ? Math.max(2, Math.round((count / distributionMax) * 100)) : 0;
                    return (
                      <div key={key} className="activity-cost-distribution__row">
                        <span className="activity-cost-distribution__label">
                          {t(distributionBucketKeyLabel(key))}
                        </span>
                        <span className="activity-cost-distribution__track" aria-hidden="true">
                          {count > 0 && (
                            <span
                              className="activity-cost-distribution__fill"
                              style={{ width: `${width}%` }}
                            />
                          )}
                        </span>
                        <span className="activity-cost-distribution__count">{count}</span>
                      </div>
                    );
                  })}
                </div>
                <p className="activity-cost-section__foot">
                  {t("activityCost.distribution.foot", { count: ratedGames })}
                </p>
              </div>

              {stats.periodGames.length > 0 && (
                <div className="activity-cost-section">
                  <header className="activity-cost-section__head">
                    <h3 className="activity-cost-section__title">{t("activityCost.rangeSpotlight.title")}</h3>
                    <span className="activity-cost-section__hint">
                      {t("activityCost.rangeSpotlight.hint")}
                    </span>
                  </header>
                  <div className="activity-cost-spotlights">
                    {stats.periodBestValue && (
                      <div className="activity-cost-spotlight activity-cost-spotlight--best">
                        <span className="activity-cost-spotlight__label">
                          <TrendingDown size={13} aria-hidden="true" />
                          {t("activityCost.rangeSpotlight.best")}
                        </span>
                        <span className="activity-cost-spotlight__value">
                          {gameDisplayName(stats.periodBestValue.game)}
                        </span>
                        <span className="activity-cost-spotlight__hint">
                          {formatCost(stats.periodBestValue.periodPerHour ?? 0, stats.periodBestValue.currency)}/
                          {t("activityCost.hourShort")} ·{" "}
                          {formatPlayTime(stats.periodBestValue.periodMinutes)}
                        </span>
                      </div>
                    )}
                    {stats.periodWorstValue && (
                      <div className="activity-cost-spotlight activity-cost-spotlight--worst">
                        <span className="activity-cost-spotlight__label">
                          <TrendingUp size={13} aria-hidden="true" />
                          {t("activityCost.rangeSpotlight.worst")}
                        </span>
                        <span className="activity-cost-spotlight__value">
                          {gameDisplayName(stats.periodWorstValue.game)}
                        </span>
                        <span className="activity-cost-spotlight__hint">
                          {formatCost(stats.periodWorstValue.periodPerHour ?? 0, stats.periodWorstValue.currency)}/
                          {t("activityCost.hourShort")} ·{" "}
                          {formatPlayTime(stats.periodWorstValue.periodMinutes)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {stats.unpricedCount > 0 && (
                <p className="activity-cost-unpriced" role="note">
                  <Info size={13} aria-hidden="true" />
                  {t("activityCost.unpricedHint", {
                    count: stats.unpricedCount,
                    names: stats.unpricedSample.map((entry) => entry.name).join(", "),
                  })}
                </p>
              )}
            </div>
          )}

          {tab === "games" && (
            <div
              className="activity-cost-tabpanel"
              role="tabpanel"
              id="activity-cost-panel-games"
              aria-labelledby="activity-cost-tab-games"
            >
              {stats.periodGames.length === 0 ? (
                <p className="activity-cost-muted">{t("activityCost.games.empty")}</p>
              ) : (
                <>
                  <div className="activity-cost-table-wrap">
                    <table className="activity-cost-table">
                      <thead>
                        <tr>
                          <th scope="col">{t("activityCost.games.game")}</th>
                          <th scope="col">{t("activityCost.games.spent")}</th>
                          <th scope="col">{t("activityCost.games.rangeTime")}</th>
                          <th scope="col">{t("activityCost.rangePerHour")}</th>
                          <th scope="col">{t("activityCost.lifetimePerHour")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {stats.periodGames.slice(0, visibleGames).map((entry) => (
                          <ValueGameRow
                            key={entry.game.id}
                            entry={entry}
                            onOpenGame={onOpenGame}
                            showPeriodRate
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {stats.periodGames.length > visibleGames && (
                    <button
                      type="button"
                      className="activity-cost-more"
                      onClick={() => setVisibleGames((value) => value + 50)}
                    >
                      {t("activityCost.showMore")}
                    </button>
                  )}
                  <p className="activity-cost-section__foot">{t("activityCost.games.foot")}</p>
                </>
              )}
            </div>
          )}

          {tab === "additions" && (
            <div
              className="activity-cost-tabpanel"
              role="tabpanel"
              id="activity-cost-panel-additions"
              aria-labelledby="activity-cost-tab-additions"
            >
              <p className="activity-cost-note" role="note">
                <Info size={13} aria-hidden="true" />
                {t("activityCost.additions.note")}
              </p>
              {groupedAdditions.length === 0 ? (
                <p className="activity-cost-muted">{t("activityCost.additions.empty")}</p>
              ) : (
                <ul className="activity-cost-additions">
                  {groupedAdditions.map(([month, entries]) => (
                    <li key={month} className="activity-cost-additions__row">
                      <span className="activity-cost-additions__month">
                        {formatMonthLabel(month, language)}
                      </span>
                      <span className="activity-cost-additions__entries">
                        {entries.map((entry) => (
                          <span key={`${month}-${entry.currency}`} className="activity-cost-additions__pill">
                            {formatCost(entry.spent, entry.currency)}
                            <span className="activity-cost-additions__games">
                              {t("activityCost.additions.games", { count: entry.games })}
                            </span>
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
