import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  BarChart3,
  Layers,
  RefreshCw,
  TrendingUp,
  X,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useOptionalGames } from "../../context/GameContext";
import { WishlistContext } from "../../context/WishlistContext";
import { formatDateTime } from "../../utils/localeFormat";
import { normalizeTitle } from "../../utils/gameTitle";
import { slugify } from "../../types/game";
import { Button } from "../ui";
import type {
  MostPlayedGame,
  MostPlayedResponse,
} from "../../types/mostPlayed";
import {
  computeMostPlayedDeltas,
  isValidMostPlayedSnapshot,
  readMostPlayedSnapshot,
  saveMostPlayedSnapshot,
  type MostPlayedDelta,
  type MostPlayedOwnership,
  type MostPlayedSnapshot,
} from "./mostPlayedDeltas";
import StoreMostPlayedLeaderboard from "./StoreMostPlayedLeaderboard";
import StoreMostPlayedMomentum from "./StoreMostPlayedMomentum";
import StoreMostPlayedInsights from "./StoreMostPlayedInsights";
import "../../styles/store-most-played.css";

const INITIAL_LIMIT = 50;
const MAX_LIMIT = 100;
const STEAM_APP_URL = /store\.steampowered\.com\/app\/(\d+)/i;

interface StoreMostPlayedModalProps {
  onClose: () => void;
}

type ModalTab = "leaderboard" | "momentum" | "insights";

const TABS: { id: ModalTab; labelKey: string; icon: typeof BarChart3 }[] = [
  { id: "leaderboard", labelKey: "store.mostPlayed.tabLeaderboard", icon: BarChart3 },
  { id: "momentum", labelKey: "store.mostPlayed.tabMomentum", icon: TrendingUp },
  { id: "insights", labelKey: "store.mostPlayed.tabInsights", icon: Layers },
];

/**
 * StoreMostPlayedModal: a live Steam most-played leaderboard with momentum,
 * insights, library/wishlist filters and inline per-game player-history charts.
 *
 * Player counts come from Steam's official charts endpoint; every row keeps a
 * SteamDB chart link for users who want the deeper SteamDB view. The initial
 * modal only loads 50 games; "Show top 100" lazily enriches the remaining 50
 * while reusing the cached chart and per-game metadata.
 */
export default function StoreMostPlayedModal({
  onClose,
}: StoreMostPlayedModalProps) {
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const gameCtx = useOptionalGames();
  const wishlistCtx = useContext(WishlistContext);

  const [games, setGames] = useState<MostPlayedGame[]>([]);
  const [limit, setLimit] = useState(INITIAL_LIMIT);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<ModalTab>("leaderboard");
  const [selectedAppId, setSelectedAppId] = useState<number | null>(null);
  const [deltas, setDeltas] = useState<Record<number, MostPlayedDelta>>({});
  const [snapshotAt, setSnapshotAt] = useState<number | null>(null);

  const modalRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const requestIdRef = useRef(0);
  const hasGamesRef = useRef(false);
  const baselineRef = useRef<MostPlayedSnapshot | null | undefined>(undefined);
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

  const loadGames = useCallback(
    async (limitToLoad: number, forceRefresh: boolean) => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      if (forceRefresh) {
        setRefreshing(true);
        if (!hasGamesRef.current) setLoading(true);
      } else if (hasGamesRef.current) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const response = await invoke<MostPlayedResponse>(
          "get_most_played_games",
          { limit: limitToLoad, forceRefresh },
        );
        if (requestId !== requestIdRef.current) return;
        const nextGames = Array.isArray(response.games) ? response.games : [];
        hasGamesRef.current = nextGames.length > 0;
        setGames(nextGames);
        setLimit(limitToLoad);
        setFetchedAt(response.fetchedAt ?? Date.now());
        setLastUpdate(response.lastUpdate ?? null);

        let baseline = baselineRef.current;
        if (baseline === undefined) {
          baseline = readMostPlayedSnapshot();
        }
        const previous = isValidMostPlayedSnapshot(baseline) ? baseline : null;
        setDeltas(computeMostPlayedDeltas(nextGames, previous));
        setSnapshotAt(previous?.at ?? null);
        const saved = saveMostPlayedSnapshot(nextGames);
        baselineRef.current = previous ?? saved;
      } catch (reason) {
        if (requestId !== requestIdRef.current) return;
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
          setLoadingMore(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadGames(INITIAL_LIMIT, false);
    return () => {
      requestIdRef.current += 1;
    };
  }, [loadGames]);

  const ownedByAppId = useMemo(() => {
    const ids = new Map<number, string>();
    for (const game of gameCtx?.games ?? []) {
      if (
        typeof game.steamAppId === "number" &&
        game.steamAppId > 0 &&
        !ids.has(game.steamAppId)
      ) {
        ids.set(game.steamAppId, game.id);
      }
    }
    return ids;
  }, [gameCtx?.games]);

  const ownedByTitle = useMemo(() => {
    const titles = new Map<string, string>();
    for (const game of gameCtx?.games ?? []) {
      const key = normalizeTitle(game.name);
      if (key && !titles.has(key)) titles.set(key, game.id);
    }
    return titles;
  }, [gameCtx?.games]);

  const wishlistAppIds = useMemo(() => {
    const ids = new Set<number>();
    for (const entry of wishlistCtx?.wishlist ?? []) {
      for (const url of entry.websites ?? []) {
        const match = STEAM_APP_URL.exec(url);
        if (match) ids.add(Number(match[1]));
      }
    }
    return ids;
  }, [wishlistCtx?.wishlist]);

  const wishlistTitles = useMemo(() => {
    const titles = new Set<string>();
    for (const entry of wishlistCtx?.wishlist ?? []) {
      const key = normalizeTitle(entry.name);
      if (key) titles.add(key);
    }
    return titles;
  }, [wishlistCtx?.wishlist]);

  const ownership = useMemo(() => {
    const map = new Map<number, MostPlayedOwnership>();
    for (const game of games) {
      const titleKey = normalizeTitle(game.name);
      const libraryGameId =
        ownedByAppId.get(game.appId) ??
        (titleKey.length > 0 ? ownedByTitle.get(titleKey) : undefined);
      map.set(game.appId, {
        owned: libraryGameId !== undefined,
        wishlisted:
          wishlistAppIds.has(game.appId) ||
          (titleKey.length > 0 && wishlistTitles.has(titleKey)),
        libraryGameId,
      });
    }
    return map;
  }, [games, ownedByAppId, ownedByTitle, wishlistAppIds, wishlistTitles]);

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
  const handleToggleGame = useCallback((appId: number) => {
    setSelectedAppId((current) => (current === appId ? null : appId));
  }, []);
  const handleOpenGamePage = useCallback(
    (game: MostPlayedGame, state?: MostPlayedOwnership) => {
      onCloseRef.current();
      if (state?.libraryGameId) {
        navigate(`/library/${encodeURIComponent(state.libraryGameId)}`);
        return;
      }
      const slug = slugify(game.name);
      navigate(`/store/${slug || encodeURIComponent(game.name)}`);
    },
    [navigate],
  );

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
                onClick={() => void loadGames(limit, true)}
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
              <div
                className="store-mp-tabs"
                role="tablist"
                aria-label={t("store.mostPlayed.tabsLabel")}
              >
                {TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`store-mp-tab${active ? " is-active" : ""}`}
                      onClick={() => setActiveTab(tab.id)}
                    >
                      <Icon size={14} aria-hidden="true" />
                      <span>{t(tab.labelKey)}</span>
                    </button>
                  );
                })}
              </div>

              {error && (
                <div className="store-mp-banner" role="alert">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>{t("store.mostPlayed.error")}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void loadGames(limit, true)}
                  >
                    {t("store.mostPlayed.retry")}
                  </Button>
                </div>
              )}

              {activeTab === "leaderboard" && (
                <StoreMostPlayedLeaderboard
                  games={games}
                  ownership={ownership}
                  selectedAppId={selectedAppId}
                  onToggleGame={handleToggleGame}
                  onOpenGame={handleOpenGamePage}
                  updatedLabel={updatedLabel}
                />
              )}
              {activeTab === "momentum" && (
                <StoreMostPlayedMomentum
                  games={games}
                  ownership={ownership}
                  deltas={deltas}
                  snapshotAt={snapshotAt}
                  selectedAppId={selectedAppId}
                  onToggleGame={handleToggleGame}
                  onOpenGame={handleOpenGamePage}
                />
              )}
              {activeTab === "insights" && <StoreMostPlayedInsights games={games} />}
            </>
          )}
        </div>

        <footer className="store-mp-footer">
          <div className="store-mp-source">
            <span className="store-mp-source__label">{t("store.mostPlayed.source")}</span>
            <span className="store-mp-source__hint">{t("store.mostPlayed.footerHint")}</span>
          </div>
          <div className="store-mp-footer-actions">
            {hasGames && limit < MAX_LIMIT && (
              <Button
                variant="secondary"
                size="sm"
                isLoading={loadingMore}
                disabled={refreshing || loading}
                onClick={() => void loadGames(MAX_LIMIT, false)}
              >
                {t("store.mostPlayed.loadTop100")}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              isLoading={refreshing || loading}
              disabled={loadingMore}
              onClick={() => void loadGames(limit, true)}
              leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            >
              {t("store.mostPlayed.refresh")}
            </Button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
