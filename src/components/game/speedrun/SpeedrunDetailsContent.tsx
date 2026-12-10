import { useEffect, useRef, type ReactNode } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type {
  SpeedrunCategory,
  SpeedrunGameBundle,
  SpeedrunHistory,
  SpeedrunLeaderboard,
  SpeedrunLevel,
  SpeedrunPersonalBest,
  SpeedrunRun,
  SpeedrunRunPlayer,
  SpeedrunUser,
} from "../../../types/speedrun";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import { Button } from "../../ui";
import { IconBookOpen, IconInfo, IconTrophy } from "../icons";
import { History, ListOrdered, Play, Search, User } from "lucide-react";
import {
  errorMessage,
  formatSpeedrunDate,
  formatSpeedrunTime,
  isRateLimitError,
  runPlayerNames,
  runVariableLabels,
  speedrunPlayerMatchesUsername,
  speedrunTimingLabel,
  type SpeedrunTabId,
} from "./speedrunFormat";

export interface SpeedrunContentLoading {
  bundle: boolean;
  leaderboard: boolean;
  history: boolean;
}

export interface SpeedrunContentErrors {
  bundle: string | null;
  leaderboard: string | null;
  history: string | null;
}

export interface SpeedrunDetailsContentProps {
  tab: SpeedrunTabId;
  bundle: SpeedrunGameBundle | null;
  leaderboard: SpeedrunLeaderboard | null;
  history: SpeedrunHistory | null;
  personalBests: SpeedrunPersonalBest[];
  selectedCategory: SpeedrunCategory | null;
  selectedLevel: SpeedrunLevel | null;
  username: string;
  hasLinkedGame: boolean;
  loading: SpeedrunContentLoading;
  errors: SpeedrunContentErrors;
  onRetryBundle: () => void;
  onRetryLeaderboard: () => void;
  onRetryHistory: () => void;
  onFindGame: () => void;
  /** Play a run's video in the in-app player instead of the OS browser. */
  onPlayVideo: (url: string, title: string) => void;
  /** More leaderboard places exist beyond the current page. */
  canLoadMore: boolean;
  onLoadMore: () => void;
}

function openExternal(
  url: string,
  showToast?: (message: string, tone: "error") => void,
): void {
  void openUrl(url).catch((err) => {
    showToast?.(String(err), "error");
  });
}

function PlayerLink({ player }: { player: SpeedrunRunPlayer }) {
  const { showToast } = useToast();
  const url = player.weblink ?? player.user?.weblink ?? null;
  const label = player.name || player.user?.name || "";
  if (!url || !label) return <span className="speedrun-player">{label || "—"}</span>;
  return (
    <a
      className="speedrun-player"
      href={url}
      onClick={(event) => {
        event.preventDefault();
        openExternal(url, showToast);
      }}
    >
      {label}
    </a>
  );
}

function PlayerList({ run }: { run: SpeedrunRun }) {
  if (run.players.length === 0) return <span className="speedrun-muted">—</span>;
  return (
    <span className="speedrun-player-list">
      {run.players.map((player, index) => (
        <span key={`${player.id ?? player.name}-${index}`}>
          {index > 0 && <span className="speedrun-player-sep">, </span>}
          <PlayerLink player={player} />
        </span>
      ))}
    </span>
  );
}

function StateBlock({
  icon,
  title,
  body,
  detail,
  actionLabel,
  onAction,
  retry,
}: {
  icon: ReactNode;
  title: string;
  body?: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  retry?: boolean;
}) {
  return (
    <div className="speedrun-state">
      <span className="speedrun-state__icon" aria-hidden>
        {icon}
      </span>
      <h3 className="speedrun-state__title">{title}</h3>
      {body && <p className="speedrun-state__body">{body}</p>}
      {detail && (
        <p className="speedrun-state__detail" title={detail}>
          {detail}
        </p>
      )}
      {actionLabel && onAction && (
        <Button
          size="sm"
          variant={retry ? "secondary" : "primary"}
          leftIcon={retry ? undefined : <Search size={14} />}
          onClick={onAction}
        >
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

function LeaderboardTable({
  leaderboard,
  bundle,
  username,
  onPlayVideo,
}: {
  leaderboard: SpeedrunLeaderboard;
  bundle: SpeedrunGameBundle | null;
  username: string;
  onPlayVideo: (url: string, title: string) => void;
}) {
  const { t, language } = useLanguage();
  const showMilliseconds = !!bundle?.game.ruleset.showMilliseconds;
  const variables = bundle?.game.variables ?? [];

  if (leaderboard.runs.length === 0) {
    return (
      <StateBlock
        icon={<IconTrophy size={26} />}
        title={t("speedrun.noRuns")}
        body={t("speedrun.noRunsBody")}
      />
    );
  }

  return (
    <div className="speedrun-table-wrap">
      <table className="speedrun-table">
        <thead>
          <tr>
            <th scope="col" className="speedrun-table__place">
              {t("speedrun.place")}
            </th>
            <th scope="col" className="speedrun-table__time">
              {t("speedrun.time")}
            </th>
            <th scope="col">{t("speedrun.players")}</th>
            <th scope="col">{t("speedrun.date")}</th>
            <th scope="col">{t("speedrun.platform")}</th>
            <th scope="col">{t("speedrun.variables")}</th>
            <th scope="col">{t("speedrun.verified")}</th>
            <th scope="col" className="speedrun-table__video">
              {t("speedrun.video")}
            </th>
          </tr>
        </thead>
        <tbody>
          {leaderboard.runs.map((entry) => {
            const run = entry.run;
            const place = entry.place ?? run.place;
            const video = run.videos[0]?.uri ?? null;
            const variablesText = runVariableLabels(run, variables).join(" · ");
            const highlighted = speedrunPlayerMatchesUsername(run, username);
            const videoTitle = [
              formatSpeedrunTime(run.times.primary, showMilliseconds),
              runPlayerNames(run),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <tr
                key={run.id}
                className={highlighted ? "speedrun-row--you" : undefined}
              >
                <td className="speedrun-table__place">{place ?? "—"}</td>
                <td className="speedrun-table__time">
                  {formatSpeedrunTime(run.times.primary, showMilliseconds)}
                </td>
                <td>
                  <PlayerList run={run} />
                </td>
                <td className="speedrun-table__date">
                  {run.date
                    ? formatSpeedrunDate(run.date, language)
                    : run.dateTime
                      ? formatSpeedrunDate(run.dateTime, language)
                      : "—"}
                </td>
                <td>{run.platform?.name ?? "—"}</td>
                <td className="speedrun-table__variables">{variablesText || "—"}</td>
                <td className="speedrun-table__date">
                  {run.verifyDate
                    ? formatSpeedrunDate(run.verifyDate, language)
                    : "—"}
                </td>
                <td className="speedrun-table__video">
                  {video ? (
                    <button
                      type="button"
                      className="speedrun-video-btn"
                      title={t("speedrun.watchRun")}
                      aria-label={t("speedrun.watchRun")}
                      onClick={() =>
                        onPlayVideo(video, videoTitle || t("speedrun.watchRun"))
                      }
                    >
                      <Play size={14} />
                    </button>
                  ) : (
                    <span className="speedrun-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Bottom-of-list trigger for the leaderboard's infinite scroll.
 *
 *  The intersection observer watches the same node that also carries the
 *  manual fallback button, so keyboard users and environments without
 *  IntersectionObserver can still ask for the next page.
 */
function LeaderboardLoadMore({
  loading,
  canLoadMore,
  onLoadMore,
}: {
  loading: boolean;
  canLoadMore: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useLanguage();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!canLoadMore || loading) return;
    const node = endRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
      },
      // Only once the end of the table is actually in view, so opening the
      // modal shows the chosen page size rather than silently loading more.
      { rootMargin: "0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [canLoadMore, loading, onLoadMore]);

  if (!canLoadMore) return null;

  return (
    <div ref={endRef} className="speedrun-load-more" aria-live="polite">
      {loading ? (
        <span className="speedrun-load-more__status">{t("speedrun.loading")}</span>
      ) : (
        <button
          type="button"
          className="speedrun-external-link"
          onClick={onLoadMore}
        >
          {t("speedrun.loadMore")}
        </button>
      )}
    </div>
  );
}

function HistoryList({
  history,
  showMilliseconds,
}: {
  history: SpeedrunHistory;
  showMilliseconds: boolean;
}) {
  const { t, language } = useLanguage();
  const points = [...history.progression].sort((a, b) => b.at - a.at);

  if (points.length === 0) {
    return (
      <StateBlock
        icon={<History size={26} />}
        title={t("speedrun.historyEmpty")}
      />
    );
  }

  return (
    <div className="speedrun-history">
      <p className="speedrun-history__meta">
        {t("speedrun.historyCount", { count: points.length })}
        {history.truncated ? ` · ${t("speedrun.truncated")}` : ""}
      </p>
      <ol className="speedrun-history__list">
        {points.map((point) => (
          <li
            key={`${point.run.id}-${point.at}`}
            className={`speedrun-history__item${
              point.run.obsolete ? " speedrun-history__item--obsolete" : ""
            }`}
          >
            <span className="speedrun-history__date">
              {formatSpeedrunDate(
                point.run.date ?? point.run.dateTime ?? null,
                language,
              ) || new Date(point.at).toLocaleDateString(language)}
            </span>
            <strong className="speedrun-history__time">
              {formatSpeedrunTime(point.time, showMilliseconds)}
            </strong>
            <span className="speedrun-history__players">
              {runPlayerNames(point.run)}
            </span>
            {point.run.obsolete && (
              <span className="speedrun-badge speedrun-badge--muted">
                {t("speedrun.obsolete")}
              </span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function RulesTab({
  bundle,
  selectedCategory,
  selectedLevel,
}: {
  bundle: SpeedrunGameBundle | null;
  selectedCategory: SpeedrunCategory | null;
  selectedLevel: SpeedrunLevel | null;
}) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const ruleset = bundle?.game.ruleset ?? null;

  return (
    <div className="speedrun-rules">
      <section className="speedrun-panel-section">
        <h3 className="speedrun-panel-title">
          <IconBookOpen size={15} />
          {t("speedrun.rulesCategory")}
          {selectedCategory && (
            <span className="speedrun-panel-title__meta">
              {selectedCategory.name}
              {selectedLevel ? ` — ${selectedLevel.name}` : ""}
            </span>
          )}
        </h3>
        {selectedCategory?.rules ? (
          <div className="speedrun-rules__text">{selectedCategory.rules}</div>
        ) : (
          <p className="speedrun-muted">{t("speedrun.noCategoryRules")}</p>
        )}
        {selectedCategory?.weblink && (
          <button
            type="button"
            className="speedrun-external-link"
            onClick={() => openExternal(selectedCategory.weblink as string, showToast)}
          >
            {t("speedrun.openCategory")}
          </button>
        )}
      </section>

      <section className="speedrun-panel-section">
        <h3 className="speedrun-panel-title">
          <IconTrophy size={15} />
          {t("speedrun.rulesGame")}
        </h3>
        {!ruleset ? (
          <p className="speedrun-muted">{t("speedrun.noData")}</p>
        ) : (
          <ul className="speedrun-rule-flags">
            <li>
              <span>{t("speedrun.rulesVerification")}</span>
              <span
                className={`speedrun-badge${
                  ruleset.requireVerification
                    ? " speedrun-badge--yes"
                    : " speedrun-badge--muted"
                }`}
              >
                {ruleset.requireVerification ? t("speedrun.yes") : t("speedrun.no")}
              </span>
            </li>
            <li>
              <span>{t("speedrun.rulesVideo")}</span>
              <span
                className={`speedrun-badge${
                  ruleset.requireVideo
                    ? " speedrun-badge--yes"
                    : " speedrun-badge--muted"
                }`}
              >
                {ruleset.requireVideo ? t("speedrun.yes") : t("speedrun.no")}
              </span>
            </li>
            <li>
              <span>{t("speedrun.rulesEmulators")}</span>
              <span
                className={`speedrun-badge${
                  ruleset.emulatorsAllowed
                    ? " speedrun-badge--yes"
                    : " speedrun-badge--muted"
                }`}
              >
                {ruleset.emulatorsAllowed ? t("speedrun.yes") : t("speedrun.no")}
              </span>
            </li>
            <li>
              <span>{t("speedrun.rulesMilliseconds")}</span>
              <span
                className={`speedrun-badge${
                  ruleset.showMilliseconds
                    ? " speedrun-badge--yes"
                    : " speedrun-badge--muted"
                }`}
              >
                {ruleset.showMilliseconds ? t("speedrun.yes") : t("speedrun.no")}
              </span>
            </li>
            <li>
              <span>{t("speedrun.rulesTiming")}</span>
              <span className="speedrun-rules__value">
                {ruleset.runTimes
                  .map((timing) => speedrunTimingLabel(timing, t))
                  .join(" · ") || "—"}
              </span>
            </li>
            <li>
              <span>{t("speedrun.rulesDefaultTiming")}</span>
              <span className="speedrun-rules__value">
                {ruleset.defaultTime
                  ? speedrunTimingLabel(ruleset.defaultTime, t)
                  : "—"}
              </span>
            </li>
          </ul>
        )}
      </section>
    </div>
  );
}

function socialLinks(user: SpeedrunUser | null): { label: string; href: string }[] {
  if (!user) return [];
  const links: { label: string; href: string }[] = [];
  if (user.twitch) {
    links.push({ label: "Twitch", href: `https://www.twitch.tv/${user.twitch}` });
  }
  if (user.youtube) {
    links.push({
      label: "YouTube",
      href: user.youtube.startsWith("http")
        ? user.youtube
        : `https://www.youtube.com/${user.youtube}`,
    });
  }
  if (user.twitter) {
    links.push({ label: "Twitter", href: `https://twitter.com/${user.twitter}` });
  }
  if (user.speedrunslive) {
    links.push({
      label: "SRL",
      href: `https://www.speedrunslive.com/profiles/#!/${user.speedrunslive}`,
    });
  }
  return links;
}

function PlayerCard({
  name,
  weblink,
  user,
  role,
}: {
  name: string;
  weblink: string | null;
  user: SpeedrunUser | null;
  role?: string | null;
}) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const links = socialLinks(user);
  const href = weblink ?? user?.weblink ?? null;
  return (
    <li className="speedrun-person">
      <div className="speedrun-person__identity">
        {href ? (
          <a
            className="speedrun-person__name"
            href={href}
            onClick={(event) => {
              event.preventDefault();
              openExternal(href, showToast);
            }}
          >
            {name}
          </a>
        ) : (
          <span className="speedrun-person__name">{name}</span>
        )}
        {role && <span className="speedrun-badge">{role}</span>}
      </div>
      {links.length > 0 && (
        <div className="speedrun-person__socials" aria-label={t("speedrun.socials")}>
          {links.map((link) => (
            <a
              key={link.href}
              href={link.href}
              onClick={(event) => {
                event.preventDefault();
                openExternal(link.href, showToast);
              }}
            >
              {link.label}
            </a>
          ))}
        </div>
      )}
    </li>
  );
}

function PlayersTab({
  bundle,
  leaderboard,
  loading,
  error,
  onRetry,
}: {
  bundle: SpeedrunGameBundle | null;
  leaderboard: SpeedrunLeaderboard | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  const { t } = useLanguage();
  const moderators = bundle?.game.moderators ?? [];

  const players = new Map<string, SpeedrunRunPlayer>();
  for (const entry of leaderboard?.runs ?? []) {
    for (const player of entry.run.players) {
      const key = player.user?.id ?? player.id ?? player.name;
      if (!key || players.has(key)) continue;
      players.set(key, player);
    }
  }

  return (
    <div className="speedrun-people">
      <section className="speedrun-panel-section">
        <h3 className="speedrun-panel-title">
          <User size={15} />
          {t("speedrun.moderators")}
        </h3>
        {moderators.length === 0 ? (
          <p className="speedrun-muted">{t("speedrun.noModerators")}</p>
        ) : (
          <ul className="speedrun-people__list">
            {moderators.map((moderator) => (
              <PlayerCard
                key={moderator.id}
                name={moderator.name}
                weblink={moderator.weblink}
                user={moderator}
                role={moderator.role}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="speedrun-panel-section">
        <h3 className="speedrun-panel-title">
          <ListOrdered size={15} />
          {t("speedrun.leaderboardPlayers")}
        </h3>
        {loading && players.size === 0 ? (
          <SkeletonRows rows={4} />
        ) : error && players.size === 0 ? (
          <StateBlock
            icon={<IconInfo size={22} />}
            title={t("speedrun.loadError")}
            detail={errorMessage(error)}
            actionLabel={t("speedrun.retry")}
            onAction={onRetry}
            retry
          />
        ) : players.size === 0 ? (
          <p className="speedrun-muted">{t("speedrun.noPlayers")}</p>
        ) : (
          <ul className="speedrun-people__list">
            {Array.from(players.entries()).map(([key, player]) => (
              <PlayerCard
                key={key}
                name={player.name}
                weblink={player.weblink}
                user={player.user}
                role={player.rel === "guest" ? t("speedrun.guest") : null}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="speedrun-skeleton-rows" aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="speedrun-skeleton speedrun-skeleton--row" />
      ))}
    </div>
  );
}

function LeaderboardTab({
  leaderboard,
  bundle,
  username,
  personalBests,
  loading,
  error,
  onRetry,
  onPlayVideo,
  canLoadMore,
  onLoadMore,
}: {
  leaderboard: SpeedrunLeaderboard | null;
  bundle: SpeedrunGameBundle | null;
  username: string;
  personalBests: SpeedrunPersonalBest[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onPlayVideo: (url: string, title: string) => void;
  canLoadMore: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useLanguage();
  if (loading && !leaderboard) return <SkeletonRows />;
  if (error && !leaderboard) {
    return (
      <StateBlock
        icon={<IconInfo size={26} />}
        title={isRateLimitError(error) ? t("speedrun.rateLimited") : t("speedrun.loadError")}
        detail={errorMessage(error)}
        actionLabel={t("speedrun.retry")}
        onAction={onRetry}
        retry
      />
    );
  }
  if (!leaderboard) {
    return (
      <StateBlock icon={<IconTrophy size={26} />} title={t("speedrun.noRuns")} />
    );
  }
  return (
    <>
      {error && <p className="speedrun-inline-error">{t("speedrun.staleWarning")}</p>}
      <LeaderboardTable
        leaderboard={leaderboard}
        bundle={bundle}
        username={username}
        onPlayVideo={onPlayVideo}
      />
      <LeaderboardLoadMore
        loading={loading}
        canLoadMore={canLoadMore}
        onLoadMore={onLoadMore}
      />
      {personalBests.length > 0 && username && (
        <p className="speedrun-muted speedrun-pb-note">
          {t("speedrun.pbHighlighted")}
        </p>
      )}
    </>
  );
}

export default function SpeedrunDetailsContent({
  tab,
  bundle,
  leaderboard,
  history,
  personalBests,
  selectedCategory,
  selectedLevel,
  username,
  hasLinkedGame,
  loading,
  errors,
  onRetryBundle,
  onRetryLeaderboard,
  onRetryHistory,
  onFindGame,
  onPlayVideo,
  canLoadMore,
  onLoadMore,
}: SpeedrunDetailsContentProps) {
  const { t } = useLanguage();

  if (!hasLinkedGame) {
    return (
      <StateBlock
        icon={<Search size={26} />}
        title={t("speedrun.empty.title")}
        body={t("speedrun.noData")}
        actionLabel={t("speedrun.findGame")}
        onAction={onFindGame}
      />
    );
  }

  if (loading.bundle && !bundle) return <SkeletonRows rows={6} />;

  if (errors.bundle && !bundle) {
    return (
      <StateBlock
        icon={<IconInfo size={26} />}
        title={t("speedrun.loadError")}
        detail={errors.bundle}
        actionLabel={t("speedrun.retry")}
        onAction={onRetryBundle}
        retry
      />
    );
  }

  if (tab === "leaderboard") {
    return (
      <LeaderboardTab
        leaderboard={leaderboard}
        bundle={bundle}
        username={username}
        personalBests={personalBests}
        loading={loading.leaderboard}
        error={errors.leaderboard}
        onRetry={onRetryLeaderboard}
        onPlayVideo={onPlayVideo}
        canLoadMore={canLoadMore}
        onLoadMore={onLoadMore}
      />
    );
  }

  if (tab === "history") {
    if (loading.history && !history) return <SkeletonRows rows={8} />;
    if (errors.history && !history) {
      return (
        <StateBlock
          icon={<IconInfo size={26} />}
          title={
            isRateLimitError(errors.history)
              ? t("speedrun.rateLimited")
              : t("speedrun.historyFailed")
          }
          detail={errors.history}
          actionLabel={t("speedrun.retry")}
          onAction={onRetryHistory}
          retry
        />
      );
    }
    if (!history) {
      return (
        <StateBlock icon={<History size={26} />} title={t("speedrun.historyEmpty")} />
      );
    }
    return <HistoryList history={history} showMilliseconds={!!bundle?.game.ruleset.showMilliseconds} />;
  }

  if (tab === "rules") {
    if (loading.bundle && !bundle) return <SkeletonRows rows={5} />;
    if (errors.bundle && !bundle) {
      return (
        <StateBlock
          icon={<IconInfo size={26} />}
          title={t("speedrun.loadError")}
          detail={errors.bundle}
          actionLabel={t("speedrun.retry")}
          onAction={onRetryBundle}
          retry
        />
      );
    }
    return (
      <RulesTab
        bundle={bundle}
        selectedCategory={selectedCategory}
        selectedLevel={selectedLevel}
      />
    );
  }

  if (loading.bundle && !bundle) return <SkeletonRows rows={5} />;
  if (errors.bundle && !bundle) {
    return (
      <StateBlock
        icon={<IconInfo size={26} />}
        title={t("speedrun.loadError")}
        detail={errors.bundle}
        actionLabel={t("speedrun.retry")}
        onAction={onRetryBundle}
        retry
      />
    );
  }

  return (
    <PlayersTab
      bundle={bundle}
      leaderboard={leaderboard}
      loading={loading.leaderboard}
      error={errors.leaderboard}
      onRetry={onRetryLeaderboard}
    />
  );
}
