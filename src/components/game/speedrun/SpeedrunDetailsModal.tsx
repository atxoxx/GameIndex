import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Game } from "../../../types/game";
import { gameDisplayName } from "../../../types/game";
import type {
  SpeedrunCategory,
  SpeedrunGameBundle,
  SpeedrunHistory,
  SpeedrunLeaderboard,
  SpeedrunLevel,
  SpeedrunPersonalBest,
  SpeedrunRun,
  SpeedrunSummary,
} from "../../../types/speedrun";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import { useSpeedrunUsername } from "../../../hooks/useSpeedrunUsername";
import { Badge, Button, SubTabs } from "../../ui";
import type { SubTabItem } from "../../ui/SubTabs";
import { IconBookOpen, IconChevronDown, IconInfo, IconX } from "../icons";
import {
  ExternalLink,
  History as HistoryIcon,
  ListOrdered,
  RefreshCw,
  Search,
  Settings2,
  Timer,
  Trophy,
  User,
} from "lucide-react";
import SpeedrunDetailsContent from "./SpeedrunDetailsContent";
import SpeedrunVideoPlayer from "./SpeedrunVideoPlayer";
import { getVideoEmbedUrl, isDirectVideoUrl } from "../video";
import {
  getSpeedrunBundle,
  getSpeedrunHistory,
  getSpeedrunLeaderboard,
  getSpeedrunPersonalBests,
  searchSpeedrunGames,
  setSpeedrunGameLink,
} from "./speedrunApi";
import {
  defaultLevelForCategory,
  errorMessage,
  findPersonalBest,
  formatSpeedrunDate,
  formatSpeedrunTime,
  groupSpeedrunCategories,
  isRateLimitError,
  pickFeaturedCategory,
  speedrunTimingLabel,
  type SpeedrunTabId,
} from "./speedrunFormat";
import "./Speedrun.css";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Extra leaderboard places requested each time the list is scrolled to its end. */
const LEADERBOARD_PAGE_SIZE = 25;
/** Mirrors the main-process clamp in features/speedrun/queries.ts. */
const LEADERBOARD_MAX_TOP = 500;

type MatchKind = SpeedrunSummary["match"];

export interface SpeedrunDetailsModalProps {
  game: Game;
  /** Card summary, used to pick the opening category and show the known WR/PB. */
  summary?: SpeedrunSummary | null;
  /** Open the manual search panel on mount (used by "find / relink"). */
  initialRelink?: boolean;
  onClose: () => void;
  /** Parent refreshes its summary after a manual link change. */
  onLinkChanged?: (speedrunGameId: string) => void;
}

function external(
  url: string | null | undefined,
  showToast?: (message: string, tone: "error") => void,
): void {
  if (!url) return;
  void openUrl(url).catch((err) => {
    showToast?.(String(err), "error");
  });
}

function RecordPlayers({ run }: { run: SpeedrunRun | null }) {
  const { showToast } = useToast();
  if (!run || run.players.length === 0) return null;
  return (
    <span className="speedrun-record__players">
      {run.players.map((player, index) => {
        const url = player.weblink ?? player.user?.weblink ?? null;
        const name = player.name || player.user?.name || "—";
        return (
          <span key={`${player.id ?? name}-${index}`}>
            {index > 0 && <span className="speedrun-player-sep">, </span>}
            {url ? (
              <a
                href={url}
                onClick={(event) => {
                  event.preventDefault();
                  external(url, showToast);
                }}
              >
                {name}
              </a>
            ) : (
              <span>{name}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}

function releaseYear(result: {
  released: number | null;
  releaseDate: string | null;
}): string | null {
  if (result.releaseDate) {
    const year = result.releaseDate.slice(0, 4);
    if (/^\d{4}$/.test(year)) return year;
  }
  if (result.released) {
    const date = new Date(result.released * 1000);
    if (!Number.isNaN(date.getTime())) return String(date.getFullYear());
  }
  return null;
}

function matchLabel(match: MatchKind, t: (key: string) => string): string {
  if (match === "manual") return t("speedrun.match.manual");
  if (match === "auto") return t("speedrun.match.auto");
  return t("speedrun.match.none");
}

export default function SpeedrunDetailsModal({
  game,
  summary,
  initialRelink = false,
  onClose,
  onLinkChanged,
}: SpeedrunDetailsModalProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const { username, setUsername } = useSpeedrunUsername();
  const headingId = useId();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const [gameId, setGameId] = useState(
    game.speedrunGameId ?? summary?.game?.id ?? "",
  );
  const [match, setMatch] = useState<MatchKind>(
    summary?.match ?? (game.speedrunGameId ? "manual" : "none"),
  );
  const [activeTab, setActiveTab] = useState<SpeedrunTabId>("leaderboard");
  const [relinkOpen, setRelinkOpen] = useState(initialRelink || !gameId);
  const [video, setVideo] = useState<{ url: string; title: string } | null>(null);

  // The card can finish its summary after the user already pressed Details.
  // Adopt that auto-matched id so the modal does not fall back to the relink
  // panel when no manual link exists.
  useEffect(() => {
    if (gameId) return;
    const autoId = summary?.game?.id;
    if (!autoId) return;
    setGameId(autoId);
    setMatch(summary?.match ?? "auto");
    setRelinkOpen(false);
  }, [gameId, summary]);

  const [bundle, setBundle] = useState<SpeedrunGameBundle | null>(null);
  const [bundleLoading, setBundleLoading] = useState(false);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [bundleTick, setBundleTick] = useState(0);

  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [selectedLevelId, setSelectedLevelId] = useState("");

  const [platformId, setPlatformId] = useState("");
  const [emulator, setEmulator] = useState<"all" | "emulated" | "real">("all");
  const [timing, setTiming] = useState("");
  const [videoOnly, setVideoOnly] = useState(false);
  /** Starting page size chosen in the toolbar. */
  const [top, setTop] = useState(10);
  /** Requested place count; grows as the user scrolls the table. */
  const [leaderboardLimit, setLeaderboardLimit] = useState(10);
  const [leaderboardHasMore, setLeaderboardHasMore] = useState(false);

  const [leaderboard, setLeaderboard] = useState<SpeedrunLeaderboard | null>(null);
  const [leaderboardLoading, setLeaderboardLoading] = useState(false);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [leaderboardTick, setLeaderboardTick] = useState(0);

  const [history, setHistory] = useState<SpeedrunHistory | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyTick, setHistoryTick] = useState(0);

  const [personalBests, setPersonalBests] = useState<SpeedrunPersonalBest[]>([]);
  const [pbLoading, setPbLoading] = useState(false);
  const [pbError, setPbError] = useState<string | null>(null);
  const [pbTick, setPbTick] = useState(0);

  const [usernameDraft, setUsernameDraft] = useState(username);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    Awaited<ReturnType<typeof searchSpeedrunGames>>
  >([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [linkingId, setLinkingId] = useState<string | null>(null);

  useEffect(() => {
    setUsernameDraft(username);
  }, [username]);

  // Focus containment and restore, shared with the HLTB sheet's behaviour.
  useEffect(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => closeRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(timer);
      openerRef.current?.focus();
    };
  }, []);

  // Open in the embedded player when the host supports embedding (YouTube,
  // Twitch) or the link is a plain video file. Anything else keeps the old
  // hand-off so a site the player cannot show is still reachable.
  const playVideo = useCallback((url: string, title: string) => {
    if (getVideoEmbedUrl(url, { autoplay: 1 }) || isDirectVideoUrl(url)) {
      setVideo({ url, title });
      return;
    }
    external(url, showToast);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (video) {
          setVideo(null);
          return;
        }
        onClose();
        return;
      }
      if (video || event.key !== "Tab") return;
      const panel = modalRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (node) => node.offsetParent !== null || node === document.activeElement,
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panel.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, video]);

  // Bundle: only fetched after the modal opens, and refetched with `refresh`
  // when the Rules view (or a relink) asks for it.
  useEffect(() => {
    if (!gameId) {
      setBundle(null);
      setBundleLoading(false);
      setBundleError(null);
      return;
    }
    let cancelled = false;
    setBundleLoading(true);
    setBundleError(null);
    getSpeedrunBundle(gameId, bundleTick > 0)
      .then((result) => {
        if (!cancelled) setBundle(result);
      })
      .catch((error) => {
        if (!cancelled) setBundleError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setBundleLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [gameId, bundleTick]);

  useEffect(() => {
    if (!bundle) return;
    setSelectedCategoryId((current) => {
      if (current && bundle.categories.some((category) => category.id === current)) {
        return current;
      }
      return (
        pickFeaturedCategory(bundle.categories, summary?.featuredCategory?.id)?.id ?? ""
      );
    });
  }, [bundle, summary?.featuredCategory?.id]);

  useEffect(() => {
    if (!bundle) return;
    const category =
      bundle.categories.find((entry) => entry.id === selectedCategoryId) ?? null;
    setSelectedLevelId((current) => {
      if (category?.type !== "per-level") return current === "" ? current : "";
      if (current && bundle.levels.some((level) => level.id === current)) return current;
      return bundle.levels[0]?.id ?? "";
    });
  }, [bundle, selectedCategoryId]);

  const featuredFromSummary =
    summary?.featuredCategory && summary.featuredCategory.id === selectedCategoryId
      ? summary.featuredCategory
      : null;
  const selectedCategory: SpeedrunCategory | null =
    bundle?.categories.find((category) => category.id === selectedCategoryId) ??
    featuredFromSummary;
  const selectedLevel: SpeedrunLevel | null =
    bundle?.levels.find((level) => level.id === selectedLevelId) ?? null;

  const groups = useMemo(
    () => groupSpeedrunCategories(bundle?.categories ?? []),
    [bundle],
  );

  const showLeaderboard = activeTab === "leaderboard" || activeTab === "players";

  // Changing game, category, level, a filter or the page size invalidates the
  // visible board and starts it back at the chosen page size. Growing the
  // limit (infinite scroll) is deliberately not in this list so the rows
  // already on screen stay put while the next page loads.
  useEffect(() => {
    setLeaderboard(null);
    setLeaderboardHasMore(false);
    setLeaderboardLimit(top);
  }, [gameId, selectedCategoryId, selectedLevelId, platformId, emulator, timing, videoOnly, top]);

  useEffect(() => {
    setHistory(null);
  }, [gameId, selectedCategoryId, selectedLevelId]);

  useEffect(() => {
    if (!showLeaderboard || !gameId || !selectedCategoryId) return;
    if (selectedCategory?.type === "per-level" && !selectedLevelId) return;
    let cancelled = false;
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    getSpeedrunLeaderboard({
      speedrunGameId: gameId,
      categoryId: selectedCategoryId,
      ...(selectedCategory?.type === "per-level" && selectedLevelId
        ? { levelId: selectedLevelId }
        : {}),
      top: leaderboardLimit,
      ...(platformId ? { platform: platformId } : {}),
      ...(emulator === "all" ? {} : { emulators: emulator === "emulated" }),
      ...(timing || bundle?.game.ruleset.defaultTime
        ? { timing: timing || bundle?.game.ruleset.defaultTime }
        : {}),
      videoOnly,
      refresh: leaderboardTick > 0,
    })
      .then((result) => {
        if (cancelled) return;
        setLeaderboard(result);
        // `top` counts places, so a full response can still have more behind
        // it. A short page means the leaderboard is exhausted.
        setLeaderboardHasMore(result.runs.length >= leaderboardLimit);
      })
      .catch((error) => {
        if (cancelled) return;
        setLeaderboardError(errorMessage(error));
        // Never leave the scroll sentinel armed after a failure: it would
        // retry the same page forever while the user stays at the bottom.
        setLeaderboardHasMore(false);
      })
      .finally(() => {
        if (!cancelled) setLeaderboardLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    showLeaderboard,
    gameId,
    selectedCategoryId,
    selectedLevelId,
    selectedCategory?.type,
    platformId,
    emulator,
    timing,
    videoOnly,
    leaderboardLimit,
    leaderboardTick,
    bundle?.game.ruleset.defaultTime,
  ]);

  useEffect(() => {
    if (activeTab !== "history" || !gameId || !selectedCategoryId) return;
    if (selectedCategory?.type === "per-level" && !selectedLevelId) return;
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError(null);
    getSpeedrunHistory({
      speedrunGameId: gameId,
      categoryId: selectedCategoryId,
      ...(selectedCategory?.type === "per-level" && selectedLevelId
        ? { levelId: selectedLevelId }
        : {}),
      max: 200,
      refresh: historyTick > 0,
    })
      .then((result) => {
        if (!cancelled) setHistory(result);
      })
      .catch((error) => {
        if (!cancelled) setHistoryError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    gameId,
    selectedCategoryId,
    selectedLevelId,
    selectedCategory?.type,
    historyTick,
  ]);

  useEffect(() => {
    const name = username.trim();
    if (!gameId || !name) {
      setPersonalBests([]);
      setPbError(null);
      setPbLoading(false);
      return;
    }
    let cancelled = false;
    setPbLoading(true);
    setPbError(null);
    getSpeedrunPersonalBests(name, gameId, pbTick > 0)
      .then((result) => {
        if (!cancelled) setPersonalBests(result);
      })
      .catch((error) => {
        if (!cancelled) setPbError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setPbLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [gameId, username, pbTick]);

  const personalBest: SpeedrunPersonalBest | null =
    findPersonalBest(personalBests, selectedCategoryId, selectedLevelId) ??
    (summary?.personalBest &&
    summary.personalBest.run.categoryId === selectedCategoryId &&
    (summary.personalBest.run.levelId || null) === (selectedLevelId || null)
      ? summary.personalBest
      : null);

  const summaryRecord =
    summary?.worldRecord &&
    (!selectedCategoryId || summary.featuredCategory?.id === selectedCategoryId)
      ? summary.worldRecord
      : null;
  const worldRecord: SpeedrunRun | null =
    leaderboard?.runs.find((entry) => (entry.place ?? entry.run.place) === 1)?.run ??
    summaryRecord;

  const showMilliseconds =
    bundle?.game.ruleset.showMilliseconds ??
    summary?.game?.ruleset.showMilliseconds ??
    false;
  const gameName =
    bundle?.game.name ?? summary?.game?.name ?? gameDisplayName(game);
  const weblink = bundle?.game.weblink ?? summary?.game?.weblink ?? null;
  const cover = bundle?.game.coverUrl ?? summary?.game?.coverUrl ?? null;

  const commitUsername = useCallback(() => {
    const next = usernameDraft.trim();
    if (next !== username) setUsername(next);
  }, [usernameDraft, username, setUsername]);

  const handleCategoryChange = (categoryId: string) => {
    setSelectedCategoryId(categoryId);
    const category = bundle?.categories.find((entry) => entry.id === categoryId) ?? null;
    setSelectedLevelId(defaultLevelForCategory(category, bundle?.levels ?? [])?.id ?? "");
  };

  const handleRefresh = () => {
    if (activeTab === "history") {
      setHistoryTick((value) => value + 1);
      return;
    }
    if (activeTab === "rules") {
      setBundleTick((value) => value + 1);
      return;
    }
    setLeaderboardTick((value) => value + 1);
    if (username.trim()) setPbTick((value) => value + 1);
  };

  // Infinite scroll: one more page of places, capped to what the backend
  // accepts. The visible rows stay mounted until the larger page arrives.
  const loadMoreLeaderboard = useCallback(() => {
    if (leaderboardLoading || !leaderboardHasMore) return;
    setLeaderboardLimit((current) =>
      Math.min(current + LEADERBOARD_PAGE_SIZE, LEADERBOARD_MAX_TOP),
    );
  }, [leaderboardLoading, leaderboardHasMore]);

  const canLoadMore =
    leaderboardHasMore && leaderboardLimit < LEADERBOARD_MAX_TOP;

  const runSearch = async () => {
    const query = searchQuery.trim();
    if (!query || searchLoading) return;
    setSearchLoading(true);
    setSearchError(null);
    try {
      const results = await searchSpeedrunGames(query, 12);
      setSearchResults(results);
    } catch (error) {
      setSearchError(errorMessage(error));
      setSearchResults([]);
    } finally {
      setSearchLoading(false);
    }
  };

  const handleLink = async (speedrunGameId: string, name: string) => {
    if (linkingId) return;
    setLinkingId(speedrunGameId);
    try {
      await setSpeedrunGameLink(game.id, speedrunGameId);
      setGameId(speedrunGameId);
      setMatch("manual");
      setRelinkOpen(false);
      setBundle(null);
      setBundleError(null);
      setBundleTick(0);
      setLeaderboard(null);
      setHistory(null);
      setSelectedCategoryId("");
      setSelectedLevelId("");
      setActiveTab("leaderboard");
      setSearchResults([]);
      setSearchQuery("");
      onLinkChanged?.(speedrunGameId);
      showToast(t("speedrun.relink.linked", { name }), "success");
    } catch (error) {
      showToast(
        t("speedrun.relink.linkFailed", { error: errorMessage(error) }),
        "error",
      );
    } finally {
      setLinkingId(null);
    }
  };

  const handleClearLink = async () => {
    if (linkingId) return;
    setLinkingId("__clear__");
    try {
      await setSpeedrunGameLink(game.id, "");
      setGameId("");
      setMatch("none");
      setRelinkOpen(true);
      setBundle(null);
      setLeaderboard(null);
      setHistory(null);
      setPersonalBests([]);
      setSelectedCategoryId("");
      setSelectedLevelId("");
      onLinkChanged?.("");
      showToast(t("speedrun.relink.cleared"), "success");
    } catch (error) {
      showToast(
        t("speedrun.relink.clearFailed", { error: errorMessage(error) }),
        "error",
      );
    } finally {
      setLinkingId(null);
    }
  };

  const tabItems: SubTabItem<SpeedrunTabId>[] = [
    {
      id: "leaderboard",
      label: t("speedrun.tabLeaderboard"),
      icon: ListOrdered,
    },
    { id: "history", label: t("speedrun.tabHistory"), icon: HistoryIcon },
    { id: "rules", label: t("speedrun.tabRules"), icon: IconBookOpen },
    { id: "players", label: t("speedrun.tabPlayers"), icon: User },
  ];

  const refreshBusy =
    activeTab === "history"
      ? historyLoading
      : activeTab === "rules"
        ? bundleLoading
        : leaderboardLoading;

  const pbTime = personalBest
    ? formatSpeedrunTime(personalBest.run.times.primary, showMilliseconds)
    : null;

  return createPortal(
    <div className="modal-backdrop" onMouseDown={onClose} role="presentation">
      <div
        ref={modalRef}
        className="modal speedrun-modal"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <header className="speedrun-modal__header">
          <div className="speedrun-modal__identity">
            {cover && (
              <img
                className="speedrun-modal__cover"
                src={cover}
                alt=""
                loading="lazy"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
            )}
            <div className="speedrun-modal__names">
              <span className="speedrun-kicker">
                <Trophy size={13} />
                {t("speedrun.title")}
                <Badge
                  variant={
                    match === "manual"
                      ? "accent"
                      : match === "auto"
                        ? "info"
                        : "default"
                  }
                >
                  {matchLabel(match, t)}
                </Badge>
              </span>
              <h2 id={headingId} className="speedrun-modal__title">
                {gameName}
              </h2>
              <div className="speedrun-modal__header-actions">
                {weblink && (
                  <button
                    type="button"
                    className="speedrun-external-link"
                    onClick={() => external(weblink, showToast)}
                  >
                    <ExternalLink size={13} />
                    {t("speedrun.openGame")}
                  </button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<RefreshCw size={14} />}
                  isLoading={refreshBusy}
                  onClick={handleRefresh}
                >
                  {t("common.refresh")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<Settings2 size={14} />}
                  active={relinkOpen}
                  onClick={() => setRelinkOpen((value) => !value)}
                >
                  {t("speedrun.changeMatch")}
                </Button>
              </div>
            </div>
          </div>

          <div className="speedrun-modal__records">
            <div className="speedrun-record">
              <span className="speedrun-record__label">
                <Trophy size={13} />
                {t("speedrun.worldRecord")}
              </span>
              <strong className="speedrun-record__time">
                {worldRecord
                  ? formatSpeedrunTime(worldRecord.times.primary, showMilliseconds)
                  : "—"}
              </strong>
              <RecordPlayers run={worldRecord} />
              {worldRecord?.date && (
                <span className="speedrun-record__meta">
                  {formatSpeedrunDate(worldRecord.date, language)}
                </span>
              )}
            </div>
            <div className="speedrun-record">
              <span className="speedrun-record__label">
                <Timer size={13} />
                {t("speedrun.yourBest")}
              </span>
              <strong className="speedrun-record__time">
                {pbTime ??
                  (username.trim() ? t("speedrun.noPb") : t("speedrun.usernameMissing"))}
              </strong>
              {personalBest ? (
                <span className="speedrun-record__meta">
                  {t("speedrun.rank", { place: personalBest.place })}
                </span>
              ) : (
                <span className="speedrun-record__meta">
                  {pbLoading ? t("speedrun.loading") : pbError ? t("speedrun.pbFailed") : ""}
                </span>
              )}
            </div>
          </div>

          <button
            ref={closeRef}
            type="button"
            className="speedrun-modal__close"
            onClick={onClose}
            aria-label={t("common.close")}
          >
            <IconX size={18} />
          </button>
        </header>

        {relinkOpen && (
          <section className="speedrun-relink">
            <div className="speedrun-relink__head">
              <div>
                <h3 className="speedrun-relink__title">
                  <Search size={15} />
                  {t("speedrun.relink.title")}
                </h3>
                <p className="speedrun-relink__desc">{t("speedrun.relink.desc")}</p>
              </div>
              {match === "manual" && (
                <Button
                  size="sm"
                  variant="ghost"
                  isLoading={linkingId === "__clear__"}
                  onClick={() => void handleClearLink()}
                >
                  {t("speedrun.relink.clear")}
                </Button>
              )}
            </div>

            {match === "auto" && (
              <p className="speedrun-relink__note">{t("speedrun.relink.autoNote")}</p>
            )}

            <form
              className="speedrun-relink__search"
              onSubmit={(event) => {
                event.preventDefault();
                void runSearch();
              }}
            >
              <input
                className="speedrun-input"
                type="search"
                value={searchQuery}
                placeholder={t("speedrun.relink.searchPlaceholder")}
                aria-label={t("speedrun.relink.searchPlaceholder")}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              <Button
                size="sm"
                variant="secondary"
                type="submit"
                leftIcon={<Search size={14} />}
                isLoading={searchLoading}
              >
                {t("speedrun.relink.search")}
              </Button>
            </form>

            {searchError && (
              <p className="speedrun-inline-error">
                {isRateLimitError(searchError)
                  ? t("speedrun.rateLimited")
                  : t("speedrun.relink.searchFailed", { error: searchError })}
              </p>
            )}

            {searchResults.length > 0 && (
              <ul className="speedrun-search-results">
                {searchResults.map((result) => {
                  const year = releaseYear(result);
                  return (
                    <li key={result.id}>
                      <button
                        type="button"
                        className={
                          result.id === gameId
                            ? "speedrun-search-result speedrun-search-result--current"
                            : "speedrun-search-result"
                        }
                        disabled={linkingId !== null}
                        onClick={() => void handleLink(result.id, result.name)}
                      >
                        {result.coverUrl ? (
                          <img
                            className="speedrun-search-result__cover"
                            src={result.coverUrl}
                            alt=""
                            loading="lazy"
                          />
                        ) : (
                          <span className="speedrun-search-result__cover speedrun-search-result__cover--empty">
                            <Trophy size={16} />
                          </span>
                        )}
                        <span className="speedrun-search-result__text">
                          <strong>{result.name}</strong>
                          <span className="speedrun-muted">
                            {[result.abbreviation, year]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        {result.id === gameId && (
                          <Badge variant="success">{t("speedrun.relink.current")}</Badge>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {!searchLoading &&
              !searchError &&
              searchQuery.trim() !== "" &&
              searchResults.length === 0 && (
                <p className="speedrun-muted">
                  {t("speedrun.relink.noResults", { query: searchQuery.trim() })}
                </p>
              )}
          </section>
        )}

        <div className="speedrun-toolbar">
          <label className="speedrun-field">
            <span>{t("speedrun.category")}</span>
            <span className="speedrun-select-wrap">
              <select
                className="speedrun-select"
                value={selectedCategoryId}
                disabled={!bundle || groups.fullGame.length + groups.perLevel.length === 0}
                onChange={(event) => handleCategoryChange(event.target.value)}
              >
                {groups.fullGame.length > 0 && (
                  <optgroup label={t("speedrun.fullGame")}>
                    {groups.fullGame.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                        {category.miscellaneous
                          ? ` · ${t("speedrun.miscellaneous")}`
                          : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                {groups.perLevel.length > 0 && (
                  <optgroup label={t("speedrun.perLevel")}>
                    {groups.perLevel.map((category) => (
                      <option key={category.id} value={category.id}>
                        {category.name}
                        {category.miscellaneous
                          ? ` · ${t("speedrun.miscellaneous")}`
                          : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <IconChevronDown size={13} />
            </span>
          </label>

          {selectedCategory?.type === "per-level" && (
            <label className="speedrun-field">
              <span>{t("speedrun.level")}</span>
              <span className="speedrun-select-wrap">
                <select
                  className="speedrun-select"
                  value={selectedLevelId}
                  onChange={(event) => setSelectedLevelId(event.target.value)}
                >
                  {(bundle?.levels ?? []).map((level) => (
                    <option key={level.id} value={level.id}>
                      {level.name}
                    </option>
                  ))}
                </select>
                <IconChevronDown size={13} />
              </span>
            </label>
          )}

          <label className="speedrun-field">
            <span>{t("speedrun.platform")}</span>
            <span className="speedrun-select-wrap">
              <select
                className="speedrun-select"
                value={platformId}
                onChange={(event) => setPlatformId(event.target.value)}
              >
                <option value="">{t("speedrun.allPlatforms")}</option>
                {(bundle?.game.platforms ?? []).map((platform) => (
                  <option key={platform.id} value={platform.id}>
                    {platform.name}
                  </option>
                ))}
              </select>
              <IconChevronDown size={13} />
            </span>
          </label>

          <label className="speedrun-field">
            <span>{t("speedrun.emulators")}</span>
            <span className="speedrun-select-wrap">
              <select
                className="speedrun-select"
                value={emulator}
                onChange={(event) =>
                  setEmulator(event.target.value as "all" | "emulated" | "real")
                }
              >
                <option value="all">{t("speedrun.emulatorsAll")}</option>
                <option value="emulated">{t("speedrun.emulatorsOnly")}</option>
                <option value="real">{t("speedrun.emulatorsNone")}</option>
              </select>
              <IconChevronDown size={13} />
            </span>
          </label>

          <label className="speedrun-field">
            <span>{t("speedrun.timing")}</span>
            <span className="speedrun-select-wrap">
              <select
                className="speedrun-select"
                value={timing}
                onChange={(event) => setTiming(event.target.value)}
              >
                <option value="">
                  {bundle?.game.ruleset.defaultTime
                    ? speedrunTimingLabel(bundle.game.ruleset.defaultTime, t)
                    : t("speedrun.timingDefault")}
                </option>
                {(bundle?.game.ruleset.runTimes ?? []).map((value) => (
                  <option key={value} value={value}>
                    {speedrunTimingLabel(value, t)}
                  </option>
                ))}
              </select>
              <IconChevronDown size={13} />
            </span>
          </label>

          <label className="speedrun-field">
            <span>{t("speedrun.top")}</span>
            <span className="speedrun-select-wrap">
              <select
                className="speedrun-select"
                value={top}
                onChange={(event) => setTop(Number(event.target.value) || 10)}
              >
                {[10, 25, 50].map((count) => (
                  <option key={count} value={count}>
                    {t("speedrun.topCount", { count })}
                  </option>
                ))}
              </select>
              <IconChevronDown size={13} />
            </span>
          </label>

          <label className="speedrun-check">
            <input
              type="checkbox"
              checked={videoOnly}
              onChange={(event) => setVideoOnly(event.target.checked)}
            />
            {t("speedrun.videoOnly")}
          </label>

          <label className="speedrun-field speedrun-field--username">
            <span>{t("speedrun.username")}</span>
            <input
              className="speedrun-input"
              type="text"
              value={usernameDraft}
              placeholder={t("speedrun.usernamePlaceholder")}
              onChange={(event) => setUsernameDraft(event.target.value)}
              onBlur={commitUsername}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitUsername();
                  event.currentTarget.blur();
                }
              }}
            />
            {pbError && <span className="speedrun-inline-error">{t("speedrun.pbFailed")}</span>}
          </label>
        </div>

        <div className="speedrun-tabbar">
          <SubTabs
            items={tabItems}
            value={activeTab}
            onChange={setActiveTab}
            ariaLabel={t("speedrun.tabsLabel")}
          />
        </div>

        <div className="modal-body speedrun-body" role="tabpanel">
          <SpeedrunDetailsContent
            tab={activeTab}
            bundle={bundle}
            leaderboard={leaderboard}
            history={history}
            personalBests={personalBests}
            selectedCategory={selectedCategory}
            selectedLevel={selectedLevel}
            username={username}
            hasLinkedGame={!!gameId}
            loading={{
              bundle: bundleLoading,
              leaderboard: leaderboardLoading,
              history: historyLoading,
            }}
            errors={{
              bundle: bundleError,
              leaderboard: leaderboardError,
              history: historyError,
            }}
            onRetryBundle={() => setBundleTick((value) => value + 1)}
            onRetryLeaderboard={() => setLeaderboardTick((value) => value + 1)}
            onRetryHistory={() => setHistoryTick((value) => value + 1)}
            onFindGame={() => setRelinkOpen(true)}
            onPlayVideo={playVideo}
            canLoadMore={canLoadMore}
            onLoadMore={loadMoreLeaderboard}
          />
        </div>

        <div className="modal-footer speedrun-footer">
          <span className="speedrun-attribution">
            <IconInfo size={12} />
            {t("speedrun.sourceNote")}{" "}
            {weblink ? (
              <a
                href={weblink}
                onClick={(event) => {
                  event.preventDefault();
                  external(weblink, showToast);
                }}
              >
                {gameName}
              </a>
            ) : (
              gameName
            )}
          </span>
          <div className="modal-footer-actions">
            <Button variant="ghost" onClick={onClose}>
              {t("common.close")}
            </Button>
            {weblink && (
              <Button
                variant="primary"
                leftIcon={<ExternalLink size={14} />}
                onClick={() => external(weblink, showToast)}
              >
                {t("speedrun.openGame")}
              </Button>
            )}
          </div>
        </div>

        {video && (
          <SpeedrunVideoPlayer
            url={video.url}
            title={video.title}
            onClose={() => setVideo(null)}
          />
        )}
      </div>
    </div>,
    document.body,
  );
}
