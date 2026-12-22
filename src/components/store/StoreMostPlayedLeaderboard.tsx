import { useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ChevronDown,
  ExternalLink,
  Globe,
  MonitorPlay,
  Search,
  X,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";
import type { MostPlayedGame } from "../../types/mostPlayed";
import type { MostPlayedOwnership } from "./mostPlayedDeltas";
import StoreMostPlayedDetail from "./StoreMostPlayedDetail";

type SortMode = "current" | "peak";
type FilterMode = "all" | "owned" | "unowned" | "wishlisted";

const FILTER_OPTIONS: { id: FilterMode; labelKey: string }[] = [
  { id: "all", labelKey: "store.mostPlayed.filterAll" },
  { id: "owned", labelKey: "store.mostPlayed.filterOwned" },
  { id: "unowned", labelKey: "store.mostPlayed.filterUnowned" },
  { id: "wishlisted", labelKey: "store.mostPlayed.filterWishlisted" },
];

export interface StoreMostPlayedLeaderboardProps {
  games: MostPlayedGame[];
  ownership: ReadonlyMap<number, MostPlayedOwnership>;
  selectedAppId: number | null;
  onToggleGame: (appId: number) => void;
  onOpenGame: (game: MostPlayedGame, ownership?: MostPlayedOwnership) => void;
  updatedLabel: string | null;
}

function openExternal(url: string): void {
  void openUrl(url).catch(() => undefined);
}

/**
 * Leaderboard tab: summary figures, current/peak sorting, search, ownership
 * filters and expandable rows with inline player-history charts.
 */
export default function StoreMostPlayedLeaderboard({
  games,
  ownership,
  selectedAppId,
  onToggleGame,
  onOpenGame,
  updatedLabel,
}: StoreMostPlayedLeaderboardProps) {
  const { t, language } = useLanguage();
  const [sort, setSort] = useState<SortMode>("current");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterMode>("all");

  const maxCurrent = useMemo(
    () => games.reduce((max, game) => Math.max(max, game.currentPlayers), 1),
    [games],
  );
  const maxPeak = useMemo(
    () => games.reduce((max, game) => Math.max(max, game.peakPlayers), 1),
    [games],
  );
  const stats = useMemo(() => {
    if (games.length === 0) return null;
    const byRank = [...games].sort((a, b) => a.rank - b.rank);
    const topGame = byRank[0] ?? null;
    const topPeakGame =
      [...games].sort((a, b) => b.peakPlayers - a.peakPlayers)[0] ?? null;
    const totalOnline = games.reduce(
      (sum, game) => sum + game.currentPlayers,
      0,
    );
    return { topGame, topPeakGame, totalOnline };
  }, [games]);

  const ordered = useMemo(() => {
    const sorted = [...games].sort((a, b) =>
      sort === "peak"
        ? b.peakPlayers - a.peakPlayers || a.rank - b.rank
        : a.rank - b.rank,
    );
    return sorted.map((game, index) => ({
      ...game,
      displayRank: sort === "peak" ? index + 1 : game.rank,
    }));
  }, [games, sort]);

  const filtered = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    return ordered.filter((game) => {
      if (wanted) {
        const matches =
          game.name.toLowerCase().includes(wanted) ||
          String(game.appId).includes(wanted);
        if (!matches) return false;
      }
      const state = ownership.get(game.appId);
      if (filter === "owned") return state?.owned ?? false;
      if (filter === "unowned") return !(state?.owned ?? false);
      if (filter === "wishlisted") return state?.wishlisted ?? false;
      return true;
    });
  }, [ordered, query, filter, ownership]);

  return (
    <div className="store-mp-panel" role="tabpanel" aria-label={t("store.mostPlayed.tabLeaderboard")}>
      {stats && (
        <div className="store-mp-stats">
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.statTopGame")}
            </span>
            <span className="store-mp-stat__value store-mp-stat__value--name">
              {stats.topGame?.name ?? "—"}
            </span>
            <span className="store-mp-stat__detail">
              {stats.topGame
                ? t("store.mostPlayed.playersOnline", {
                    count: formatNumber(stats.topGame.currentPlayers, language),
                  })
                : ""}
            </span>
          </div>
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.statTotalOnline")}
            </span>
            <span className="store-mp-stat__value">
              {formatNumber(stats.totalOnline, language)}
            </span>
          </div>
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.statTopPeak")}
            </span>
            <span className="store-mp-stat__value">
              {stats.topPeakGame
                ? formatNumber(stats.topPeakGame.peakPlayers, language)
                : "—"}
            </span>
            <span className="store-mp-stat__detail">
              {stats.topPeakGame?.name ?? ""}
            </span>
          </div>
          <div className="store-mp-stat">
            <span className="store-mp-stat__label">
              {t("store.mostPlayed.statTracked")}
            </span>
            <span className="store-mp-stat__value">
              {formatNumber(games.length, language)}
            </span>
          </div>
        </div>
      )}

      <div className="store-mp-toolbar">
        <label className="store-mp-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="store-mp-search__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("store.mostPlayed.searchPlaceholder")}
            aria-label={t("store.mostPlayed.searchLabel")}
          />
          {query && (
            <button
              type="button"
              className="store-mp-search__clear"
              onClick={() => setQuery("")}
              aria-label={t("store.mostPlayed.clearSearch")}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </label>
        <div
          className="store-mp-sort"
          role="group"
          aria-label={t("store.mostPlayed.sortLabel")}
        >
          <button
            type="button"
            className={`store-mp-sort__btn${sort === "current" ? " is-active" : ""}`}
            aria-pressed={sort === "current"}
            onClick={() => setSort("current")}
          >
            {t("store.mostPlayed.sortCurrent")}
          </button>
          <button
            type="button"
            className={`store-mp-sort__btn${sort === "peak" ? " is-active" : ""}`}
            aria-pressed={sort === "peak"}
            onClick={() => setSort("peak")}
          >
            {t("store.mostPlayed.sortPeak")}
          </button>
        </div>
        {updatedLabel && <span className="store-mp-updated">{updatedLabel}</span>}
      </div>

      <div
        className="store-mp-filters"
        role="group"
        aria-label={t("store.mostPlayed.filterLabel")}
      >
        {FILTER_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`store-mp-filter-btn${filter === option.id ? " is-active" : ""}`}
            aria-pressed={filter === option.id}
            onClick={() => setFilter(option.id)}
          >
            {t(option.labelKey)}
          </button>
        ))}
      </div>

      <div className="store-mp-list">
        <div className="store-mp-list-head" aria-hidden="true">
          <span>#</span>
          <span>{t("store.mostPlayed.game")}</span>
          <span>{t("store.mostPlayed.current")}</span>
          <span>{t("store.mostPlayed.peak")}</span>
          <span />
        </div>
        {filtered.length === 0 ? (
          <div className="store-mp-no-matches">
            {query.trim()
              ? t("store.mostPlayed.noMatches", { query: query.trim() })
              : t("store.mostPlayed.noFilterMatches")}
          </div>
        ) : (
          <div
            className="store-mp-rows"
            role="list"
            aria-label={t("store.mostPlayed.title")}
          >
            {filtered.map((game) => {
              const currentPct = Math.max(
                2,
                Math.min(100, Math.round((game.currentPlayers / maxCurrent) * 100)),
              );
              const peakPct = Math.max(
                2,
                Math.min(100, Math.round((game.peakPlayers / maxPeak) * 100)),
              );
              const expanded = selectedAppId === game.appId;
              const state = ownership.get(game.appId);
              return (
                <div key={game.appId} className="store-mp-row-group" role="listitem">
                  <div
                    className={`store-mp-row${game.displayRank <= 3 ? " is-top" : ""}${expanded ? " is-expanded" : ""}`}
                    onClick={() => onToggleGame(game.appId)}
                  >
                    <span className="store-mp-rank">{game.displayRank}</span>
                    <div className="store-mp-game">
                      <div className="store-mp-art">
                        {game.headerUrl && (
                          <img
                            src={game.headerUrl}
                            alt=""
                            loading="lazy"
                            onError={(event) => {
                              const img = event.currentTarget;
                              if (game.capsuleUrl && img.dataset.fallback !== "1") {
                                img.dataset.fallback = "1";
                                img.src = game.capsuleUrl;
                              } else {
                                img.style.display = "none";
                              }
                            }}
                          />
                        )}
                      </div>
                      <div className="store-mp-game__text">
                        <span className="store-mp-name">{game.name}</span>
                        <div className="store-mp-game__meta">
                          <span className="store-mp-appid">AppID {game.appId}</span>
                          {game.isFree && (
                            <span className="store-mp-tag store-mp-tag--free">
                              {t("store.mostPlayed.badgeFree")}
                            </span>
                          )}
                          {state?.owned && (
                            <span className="store-mp-tag store-mp-tag--owned">
                              {t("store.mostPlayed.badgeOwned")}
                            </span>
                          )}
                          {state?.wishlisted && (
                            <span className="store-mp-tag store-mp-tag--wishlisted">
                              {t("store.mostPlayed.badgeWishlisted")}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div
                      className={`store-mp-metric${sort === "current" ? " is-active" : ""}`}
                    >
                      <span className="store-mp-metric__value">
                        {formatNumber(game.currentPlayers, language)}
                      </span>
                      <span className="store-mp-bar" aria-hidden="true">
                        <span style={{ width: `${currentPct}%` }} />
                      </span>
                    </div>
                    <div
                      className={`store-mp-metric store-mp-metric--peak${sort === "peak" ? " is-active" : ""}`}
                    >
                      <span className="store-mp-metric__value">
                        {formatNumber(game.peakPlayers, language)}
                      </span>
                      <span
                        className="store-mp-bar store-mp-bar--peak"
                        aria-hidden="true"
                      >
                        <span style={{ width: `${peakPct}%` }} />
                      </span>
                    </div>
                    <div className="store-mp-actions">
                      <button
                        type="button"
                        className="store-mp-icon-btn"
                        title={t("store.mostPlayed.openGameIndex")}
                        aria-label={t("store.mostPlayed.openGameIndex")}
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenGame(game, state);
                        }}
                      >
                        <MonitorPlay size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="store-mp-icon-btn"
                        title={t("store.mostPlayed.openSteamDb")}
                        aria-label={t("store.mostPlayed.openSteamDb")}
                        onClick={(event) => {
                          event.stopPropagation();
                          openExternal(game.steamDbUrl);
                        }}
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="store-mp-icon-btn"
                        title={t("store.mostPlayed.openSteam")}
                        aria-label={t("store.mostPlayed.openSteam")}
                        onClick={(event) => {
                          event.stopPropagation();
                          openExternal(game.storeUrl);
                        }}
                      >
                        <Globe size={14} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={`store-mp-icon-btn store-mp-expand-btn${expanded ? " is-expanded" : ""}`}
                        title={t("store.mostPlayed.toggleDetails", { game: game.name })}
                        aria-label={t("store.mostPlayed.toggleDetails", { game: game.name })}
                        aria-expanded={expanded}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleGame(game.appId);
                        }}
                      >
                        <ChevronDown size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {expanded && (
                    <div className="store-mp-row-detail">
                      <StoreMostPlayedDetail
                        game={game}
                        ownership={state}
                        onClose={() => onToggleGame(game.appId)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
