import { lazy, memo, useCallback, useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Game } from "../../../types/game";
import { gameDisplayName } from "../../../types/game";
import type { SpeedrunRun, SpeedrunSummary } from "../../../types/speedrun";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import { useGameCardActions } from "../../../context/GameContext";
import { useSpeedrunUsername } from "../../../hooks/useSpeedrunUsername";
import { Badge, Button } from "../../ui";
import AsyncSurface from "../../AsyncSurface";
import { IconInfo, IconRefresh, IconTrophy } from "../icons";
import { ExternalLink, RefreshCw, Search, Trophy } from "lucide-react";
import { getSpeedrunSummary } from "./speedrunApi";
import {
  errorMessage,
  formatSpeedrunDate,
  formatSpeedrunTime,
  isRateLimitError,
  runPlayerNames,
} from "./speedrunFormat";
import "./Speedrun.css";

// The modal is only needed after the details button; keep its table/tabs code
// out of the game-page chunk.
const SpeedrunDetailsModal = lazy(() => import("./SpeedrunDetailsModal"));

interface SpeedrunCardProps {
  game: Game;
}

function openExternal(
  url: string | null | undefined,
  showToast?: (message: string, tone: "error") => void,
): void {
  if (!url) return;
  void openUrl(url).catch((err) => {
    showToast?.(String(err), "error");
  });
}

function RunPlayers({ run }: { run: SpeedrunRun }) {
  const { showToast } = useToast();
  if (run.players.length === 0) return <span className="speedrun-muted">—</span>;
  return (
    <span className="speedrun-player-list">
      {run.players.map((player, index) => {
        const url = player.weblink ?? player.user?.weblink ?? null;
        const name = player.name || player.user?.name || "—";
        return (
          <span key={`${player.id ?? name}-${index}`}>
            {index > 0 && <span className="speedrun-player-sep">, </span>}
            {url ? (
              <a
                href={url}
                className="speedrun-player"
                onClick={(event) => {
                  event.preventDefault();
                  openExternal(url, showToast);
                }}
              >
                {name}
              </a>
            ) : (
              <span className="speedrun-player">{name}</span>
            )}
          </span>
        );
      })}
    </span>
  );
}

function CardSkeleton() {
  return (
    <div className="speedrun-card__skeleton" aria-hidden>
      <span className="speedrun-skeleton speedrun-skeleton--hero" />
      <span className="speedrun-skeleton speedrun-skeleton--line" />
      <span className="speedrun-skeleton speedrun-skeleton--line speedrun-skeleton--short" />
      <span className="speedrun-skeleton speedrun-skeleton--row" />
      <span className="speedrun-skeleton speedrun-skeleton--row" />
      <span className="speedrun-skeleton speedrun-skeleton--row" />
    </div>
  );
}

function SpeedrunCard({ game }: SpeedrunCardProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const { updateGame } = useGameCardActions();
  const { username, setUsername } = useSpeedrunUsername();
  const [usernameDraft, setUsernameDraft] = useState(username);
  useEffect(() => {
    setUsernameDraft(username);
  }, [username]);

  const [summary, setSummary] = useState<SpeedrunSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [relinkOnOpen, setRelinkOnOpen] = useState(false);
  // `null` = follow the game row; a string (including "") is the link the
  // modal just wrote, so the card reacts before the GameContext round-trip.
  const [linkOverride, setLinkOverride] = useState<string | null>(null);
  const effectiveLink = linkOverride ?? game.speedrunGameId ?? "";
  const requestIdRef = useRef(0);

  const load = useCallback(
    async (refresh: boolean): Promise<boolean> => {
      const requestId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const result = await getSpeedrunSummary({
          gameName: game.name,
          ...(game.steamAppId != null ? { steamAppId: game.steamAppId } : {}),
          ...(effectiveLink ? { speedrunGameId: effectiveLink } : {}),
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(refresh ? { refresh: true } : {}),
        });
        if (requestIdRef.current !== requestId) return false;
        setSummary(result);
        return true;
      } catch (caught) {
        if (requestIdRef.current !== requestId) return false;
        setError(errorMessage(caught));
        return false;
      } finally {
        if (requestIdRef.current === requestId) setLoading(false);
      }
    },
    [game.name, game.steamAppId, effectiveLink, username],
  );

  const gameIdentityRef = useRef(`${game.id}|${effectiveLink}`);

  useEffect(() => {
    const next = `${game.id}|${effectiveLink}`;
    if (gameIdentityRef.current === next) return;
    gameIdentityRef.current = next;
    setSummary(null);
    setError(null);
  }, [game.id, effectiveLink]);

  useEffect(() => {
    void load(false);
  }, [load]);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    const ok = await load(true);
    showToast(
      ok ? t("speedrun.refreshed") : t("speedrun.refreshFailed"),
      ok ? "success" : "error",
    );
    setRefreshing(false);
  };

  const openDetails = (relink = false) => {
    setRelinkOnOpen(relink);
    setDetailsOpen(true);
  };

  const status = summary?.status ?? null;
  const isRateLimited = isRateLimitError(error ?? summary?.error);
  const showEmpty =
    !error &&
    !loading &&
    (!summary || status === "not_found" || (status === "ok" && !summary.game));
  const showError =
    !!error || status === "error";
  const featuredCategory = summary?.featuredCategory ?? null;
  const showMilliseconds = !!summary?.game?.ruleset.showMilliseconds;
  const topRuns = summary?.topRuns.slice(0, 3) ?? [];
  const gameName = summary?.game?.name ?? gameDisplayName(game);
  const weblink = summary?.game?.weblink ?? null;
  const personalBest = summary?.personalBest ?? null;
  const worldRecord = summary?.worldRecord ?? null;

  return (
    <section className="game-section speedrun-card">
      <h2 className="game-section-title">
        <Trophy size={16} />
        {t("speedrun.title")}
        <span className="speedrun-card__title-actions">
          {status === "ok" && summary?.match && summary.match !== "none" && (
            <Badge variant={summary.match === "manual" ? "accent" : "info"}>
              {summary.match === "manual"
                ? t("speedrun.match.manual")
                : t("speedrun.match.auto")}
            </Badge>
          )}
          <button
            type="button"
            className="speedrun-icon-btn"
            title={t("common.refresh")}
            aria-label={t("common.refresh")}
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <RefreshCw size={14} className={refreshing ? "is-spinning" : undefined} />
          </button>
          <button
            type="button"
            className="speedrun-card__details-btn"
            onClick={() => openDetails(false)}
          >
            <IconInfo size={13} />
            {t("common.details")}
          </button>
        </span>
      </h2>

      {loading && !summary ? (
        <CardSkeleton />
      ) : showError ? (
        <div className="speedrun-card__state">
          <p className="speedrun-card__state-title">
            {isRateLimited ? t("speedrun.rateLimited") : t("speedrun.loadError")}
          </p>
          {(error ?? summary?.error) && (
            <p className="speedrun-card__state-detail" title={error ?? summary?.error ?? ""}>
              {error ?? summary?.error}
            </p>
          )}
          <div className="speedrun-card__state-actions">
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<IconRefresh size={13} />}
              isLoading={refreshing}
              onClick={() => void handleRefresh()}
            >
              {t("speedrun.retry")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => openDetails(true)}>
              {t("speedrun.findGame")}
            </Button>
          </div>
        </div>
      ) : showEmpty ? (
        <div className="speedrun-card__state">
          <IconTrophy size={24} className="speedrun-card__state-icon" />
          <p className="speedrun-card__state-title">{t("speedrun.empty.title")}</p>
          <p className="speedrun-card__state-body">
            {t("speedrun.empty.body", { name: gameName })}
          </p>
          <div className="speedrun-card__state-actions">
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<Search size={13} />}
              onClick={() => openDetails(true)}
            >
              {t("speedrun.findGame")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="speedrun-card__body">
          <div className="speedrun-card__game">
            {summary?.game?.coverUrl && (
              <img
                className="speedrun-card__cover"
                src={summary.game.coverUrl}
                alt=""
                loading="lazy"
                onError={(event) => {
                  event.currentTarget.style.display = "none";
                }}
              />
            )}
            <div className="speedrun-card__game-text">
              <span className="speedrun-card__label">
                {featuredCategory
                  ? t("speedrun.featured")
                  : t("speedrun.gameLabel")}
              </span>
              <button
                type="button"
                className="speedrun-card__game-name"
                onClick={() => openDetails(false)}
              >
                {featuredCategory?.name ?? gameName}
              </button>
            </div>
          </div>

          <div className="speedrun-card__wr">
            <span className="speedrun-card__label">
              <IconTrophy size={12} />
              {t("speedrun.worldRecord")}
            </span>
            {worldRecord ? (
              <>
                <button
                  type="button"
                  className="speedrun-card__time"
                  onClick={() => openDetails(false)}
                >
                  {formatSpeedrunTime(worldRecord.times.primary, showMilliseconds)}
                </button>
                <RunPlayers run={worldRecord} />
                {worldRecord.date && (
                  <span className="speedrun-card__meta">
                    {formatSpeedrunDate(worldRecord.date, language)}
                  </span>
                )}
              </>
            ) : (
              <span className="speedrun-muted">{t("speedrun.noRecord")}</span>
            )}
          </div>

          <div className="speedrun-card__pb">
            <span className="speedrun-card__label">{t("speedrun.yourBest")}</span>
            {username.trim() ? (
              personalBest ? (
                <>
                  <strong>
                    {formatSpeedrunTime(
                      personalBest.run.times.primary,
                      showMilliseconds,
                    )}
                  </strong>
                  <span className="speedrun-card__meta">
                    {t("speedrun.rank", { place: personalBest.place })}
                    {personalBest.category?.name
                      ? ` · ${personalBest.category.name}`
                      : ""}
                  </span>
                </>
              ) : (
                <span className="speedrun-muted">{t("speedrun.noPb")}</span>
              )
            ) : (
              <form
                className="speedrun-card__username-prompt"
                onSubmit={(event) => {
                  event.preventDefault();
                  const next = usernameDraft.trim();
                  if (next) setUsername(next);
                }}
              >
                <span className="speedrun-muted">{t("speedrun.usernameMissing")}</span>
                <input
                  value={usernameDraft}
                  onChange={(e) => setUsernameDraft(e.target.value)}
                  placeholder={t("speedrun.usernamePlaceholder")}
                  aria-label={t("speedrun.username")}
                />
                <Button type="submit" size="sm" variant="secondary" disabled={!usernameDraft.trim()}>
                  {t("common.save")}
                </Button>
                <button
                  type="button"
                  className="speedrun-card__link-btn"
                  onClick={() => openDetails(false)}
                >
                  {t("common.details")}
                </button>
              </form>
            )}
          </div>

          <div className="speedrun-card__runs">
            <span className="speedrun-card__label">{t("speedrun.topRuns")}</span>
            {topRuns.length === 0 ? (
              <p className="speedrun-muted">{t("speedrun.noRuns")}</p>
            ) : (
              <ol className="speedrun-card__run-list">
                {topRuns.map((entry) => (
                  <li key={entry.run.id} className="speedrun-card__run">
                    <span className="speedrun-card__place">
                      {entry.place ?? entry.run.place ?? "—"}
                    </span>
                    <span className="speedrun-card__run-time">
                      {formatSpeedrunTime(
                        entry.run.times.primary,
                        showMilliseconds,
                      )}
                    </span>
                    <span className="speedrun-card__run-player" title={runPlayerNames(entry.run)}>
                      {runPlayerNames(entry.run) || "—"}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="speedrun-card__stats">
            <span>
              {t("speedrun.categoryCount", {
                count: summary?.categoryCount ?? 0,
              })}
            </span>
            <span>
              {t("speedrun.recordCount", {
                count: summary?.recordCount ?? 0,
              })}
            </span>
          </div>

          <div className="speedrun-card__footer">
            <span className="speedrun-attribution">
              {t("speedrun.sourceNote")}
              {summary?.fetchedAt ? (
                <span className="speedrun-card__fetched">
                  {" · "}
                  {t("speedrun.fetchedAt", {
                    time: new Date(
                      summary.fetchedAt < 1e12 ? summary.fetchedAt * 1000 : summary.fetchedAt,
                    ).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
                  })}
                  {Date.now() -
                    (summary.fetchedAt < 1e12 ? summary.fetchedAt * 1000 : summary.fetchedAt) >
                  24 * 60 * 60_000
                    ? ` · ${t("speedrun.mayBeStale")}`
                    : ""}
                </span>
              ) : null}
            </span>
            {weblink && (
              <button
                type="button"
                className="speedrun-external-link"
                onClick={() => openExternal(weblink, showToast)}
              >
                <ExternalLink size={12} />
                {gameName}
              </button>
            )}
          </div>
        </div>
      )}

      {detailsOpen && (
        <AsyncSurface mode="overlay" timeoutMs={8_000}>
          <SpeedrunDetailsModal
            game={game}
            summary={summary}
            initialRelink={relinkOnOpen}
            onClose={() => setDetailsOpen(false)}
            onLinkChanged={(speedrunGameId) => {
              setLinkOverride(speedrunGameId);
              updateGame(game.id, {
                speedrunGameId: speedrunGameId || null,
              });
            }}
          />
        </AsyncSurface>
      )}
    </section>
  );
}

export default memo(SpeedrunCard);
