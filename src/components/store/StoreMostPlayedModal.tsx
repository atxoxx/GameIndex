import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AlertTriangle,
  BarChart3,
  ExternalLink,
  Globe,
  RefreshCw,
  Search,
  TrendingUp,
  X,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime, formatNumber } from "../../utils/localeFormat";
import { Button } from "../ui";
import type {
  MostPlayedGame,
  MostPlayedResponse,
} from "../../types/mostPlayed";
import "../../styles/store-most-played.css";

const MOST_PLAYED_LIMIT = 50;

interface StoreMostPlayedModalProps {
  onClose: () => void;
}

type SortMode = "current" | "peak";

function openExternal(url: string): void {
  void openUrl(url).catch(() => undefined);
}

/**
 * StoreMostPlayedModal: a live Steam most-played leaderboard.
 *
 * Player counts come from Steam's official charts endpoint; every row keeps a
 * SteamDB chart link for users who want the deeper SteamDB view. The modal
 * lazy-fetches only when opened, caches its response in the backend for five
 * minutes and supports a manual refresh.
 */
export default function StoreMostPlayedModal({
  onClose,
}: StoreMostPlayedModalProps) {
  const { t, language } = useLanguage();
  const [games, setGames] = useState<MostPlayedGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [sort, setSort] = useState<SortMode>("current");
  const [query, setQuery] = useState("");

  const modalRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const requestIdRef = useRef(0);
  const hasGamesRef = useRef(false);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const root = modalRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, []);

  const load = useCallback(async (forceRefresh: boolean) => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    if (forceRefresh) {
      setRefreshing(true);
      if (!hasGamesRef.current) setLoading(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const response = await invoke<MostPlayedResponse>("get_most_played_games", {
        limit: MOST_PLAYED_LIMIT,
        forceRefresh,
      });
      if (requestId !== requestIdRef.current) return;
      const nextGames = Array.isArray(response.games) ? response.games : [];
      hasGamesRef.current = nextGames.length > 0;
      setGames(nextGames);
      setFetchedAt(response.fetchedAt ?? Date.now());
      setLastUpdate(response.lastUpdate ?? null);
    } catch (reason) {
      if (requestId !== requestIdRef.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (requestId === requestIdRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const maxCurrent = useMemo(
    () => games.reduce((max, game) => Math.max(max, game.currentPlayers), 1),
    [games],
  );
  const maxPeak = useMemo(
    () => games.reduce((max, game) => Math.max(max, game.peakPlayers), 1),
    [games],
  );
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
    if (!wanted) return ordered;
    return ordered.filter(
      (game) =>
        game.name.toLowerCase().includes(wanted) ||
        String(game.appId).includes(wanted),
    );
  }, [ordered, query]);

  const stats = useMemo(() => {
    if (games.length === 0) return null;
    const byRank = [...games].sort((a, b) => a.rank - b.rank);
    const topGame = byRank[0] ?? null;
    const topPeakGame = [...games].sort(
      (a, b) => b.peakPlayers - a.peakPlayers,
    )[0] ?? null;
    const totalOnline = games.reduce(
      (sum, game) => sum + game.currentPlayers,
      0,
    );
    return { topGame, topPeakGame, totalOnline };
  }, [games]);

  const updatedAt = lastUpdate ?? fetchedAt;
  const updatedLabel = updatedAt
    ? t("store.mostPlayed.updated", {
        when: formatDateTime(updatedAt, language, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      })
    : null;

  const hasGames = games.length > 0;

  return createPortal(
    <div className="store-mp-scrim" onClick={onClose}>
      <div
        className="store-mp-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="store-mp-title"
        ref={modalRef}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="store-mp-header">
          <div className="store-mp-heading">
            <span className="store-mp-heading__icon" aria-hidden="true">
              <TrendingUp size={20} />
            </span>
            <div className="store-mp-heading__text">
              <span className="store-mp-eyebrow">{t("store.mostPlayed.eyebrow")}</span>
              <h2 id="store-mp-title">{t("store.mostPlayed.title")}</h2>
              <p className="store-mp-subtitle">{t("store.mostPlayed.subtitle")}</p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            leftIcon={<X size={16} aria-hidden="true" />}
            ref={closeRef}
            onClick={onClose}
            aria-label={t("store.mostPlayed.close")}
          />
        </header>

        <div className="store-mp-body">
          {loading ? (
            <div className="store-mp-status">
              <div className="store-spinner" />
              <span>{t("store.mostPlayed.loading")}</span>
            </div>
          ) : error && !hasGames ? (
            <div className="store-mp-status store-mp-status--error" role="alert">
              <AlertTriangle size={24} aria-hidden="true" />
              <p>{t("store.mostPlayed.error")}</p>
              <span className="store-mp-status__detail">{error}</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void load(true)}
              >
                {t("store.mostPlayed.retry")}
              </Button>
            </div>
          ) : !hasGames ? (
            <div className="store-mp-status">
              <BarChart3 size={24} aria-hidden="true" />
              <p>{t("store.mostPlayed.empty")}</p>
            </div>
          ) : (
            <>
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
                            count: formatNumber(
                              stats.topGame.currentPlayers,
                              language,
                            ),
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

              {error && (
                <div className="store-mp-banner" role="alert">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{t("store.mostPlayed.error")}</span>
                  <Button variant="ghost" size="sm" onClick={() => void load(true)}>
                    {t("store.mostPlayed.retry")}
                  </Button>
                </div>
              )}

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
                    {t("store.mostPlayed.noMatches", { query: query.trim() })}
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
                      return (
                        <div
                          key={game.appId}
                          className={`store-mp-row${game.displayRank <= 3 ? " is-top" : ""}`}
                          role="listitem"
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
                                    if (
                                      game.capsuleUrl &&
                                      img.dataset.fallback !== "1"
                                    ) {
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
                              <span className="store-mp-appid">AppID {game.appId}</span>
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
                              title={t("store.mostPlayed.openSteamDb")}
                              aria-label={t("store.mostPlayed.openSteamDb")}
                              onClick={() => openExternal(game.steamDbUrl)}
                            >
                              <ExternalLink size={14} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="store-mp-icon-btn"
                              title={t("store.mostPlayed.openSteam")}
                              aria-label={t("store.mostPlayed.openSteam")}
                              onClick={() => openExternal(game.storeUrl)}
                            >
                              <Globe size={14} aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <footer className="store-mp-footer">
          <div className="store-mp-source">
            <span className="store-mp-source__label">{t("store.mostPlayed.source")}</span>
            <span className="store-mp-source__hint">{t("store.mostPlayed.footerHint")}</span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            isLoading={refreshing || loading}
            onClick={() => void load(true)}
            leftIcon={<RefreshCw size={14} aria-hidden="true" />}
          >
            {t("store.mostPlayed.refresh")}
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
