import { useCallback, useContext, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  EyeOff,
  Globe,
  Link2,
  Maximize2,
  Play,
  RefreshCw,
  Star,
} from "lucide-react";
import { UNSAFE_NavigationContext } from "react-router-dom";
import type { WebGameDetail, WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatNumber } from "../../utils/localeFormat";
import { sanitizeRichHtml } from "../../utils/sanitizeHtml";
import {
  rememberWebGamePlayed,
  useWebGameFavourites,
  useWebGameHidden,
} from "../../utils/webGamePrefs";
import { webGameTint } from "../../pages/deals/dealsConstants";
import ImageLightbox from "../game/ImageLightbox";
import { Button, ConfirmModal, Skeleton, SkeletonText } from "../ui";
import DealModalShell, { DealModalSection, DealModalStat } from "./DealModalShell";
import "../../styles/page-webgame.css";
import "./WebGameDetailModal.css";

interface WebGameDetailModalProps {
  game: WebGameSummary | null;
  onClose: () => void;
  onOpenUrl: (url: string | null | undefined) => void;
  /** Move to the previous/next game in the list the modal was opened from. */
  onNavigate?: (direction: -1 | 1) => void;
  /** Which neighbours exist; both default to enabled when omitted. */
  canNavigate?: { prev: boolean; next: boolean };
  /** Browse a genre/tag/author label. Falls back to copying the label. */
  onTagClick?: (label: string) => void;
  /** Alias for onTagClick, for parents that name the browse action this way. */
  onBrowseTag?: (label: string) => void;
  /** Sibling feed entries, for "also on other portals" switch buttons. */
  siblings?: WebGameSummary[];
  /** Switch the modal to another portal's copy of the same game. */
  onSwitchGame?: (game: WebGameSummary) => void;
}

/**
 * Backend fields the shared types do not carry yet (playMode/technology on
 * summaries, stale/alsoOnGames on details). Read defensively so the modal
 * keeps working with older payloads that omit them.
 */
type PlayMode = "framed" | "top-level" | "external" | "none";
type SummaryExtras = { playMode?: PlayMode; technology?: string | null };
type DetailExtras = SummaryExtras & {
  stale?: boolean;
  alsoOnGames?: WebGameSummary[];
};

function normalizeTitle(title: string): string {
  return title.toLowerCase().trim().replace(/\s+/g, " ");
}

function isHiddenKey(hiddenKeys: unknown, key: string): boolean {
  if (hiddenKeys instanceof Set) return hiddenKeys.has(key);
  if (Array.isArray(hiddenKeys)) return hiddenKeys.includes(key);
  return false;
}

interface Failure {
  message: string;
  rateLimited: boolean;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

function toFailure(error: unknown): Failure {
  const message = describeError(error);
  return {
    message,
    rateLimited: /rate.?limit|too many requests|\b429\b/i.test(message),
  };
}

/**
 * Router-optional navigation.
 *
 * The modal is also rendered in isolation (tests, storybook-style previews)
 * where there is no <Router>; reading the context directly lets the "Open full
 * page" action stay a no-op there instead of throwing from `useNavigate`.
 */
type RouterNavigation = {
  navigator?: { push?: (to: string, state?: unknown) => void };
};

function useOptionalNavigate(): (to: string, state?: unknown) => void {
  const navigation = useContext(
    UNSAFE_NavigationContext,
  ) as unknown as RouterNavigation | null;

  return useCallback(
    (to: string, state?: unknown) => {
      if (navigation?.navigator?.push) {
        navigation.navigator.push(to, state);
        return;
      }
      if (typeof window !== "undefined") window.location.hash = to;
    },
    [navigation],
  );
}

/**
 * Web-game detail modal.
 *
 * Cards open this instead of navigating: the grid keeps its scroll position and
 * the portal's detail page is only fetched for the game the reader picked.
 */
export default function WebGameDetailModal({
  game,
  onClose,
  onOpenUrl,
  onNavigate,
  canNavigate,
  onTagClick,
  onBrowseTag,
  siblings,
  onSwitchGame,
}: WebGameDetailModalProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const copyText = useCopyToClipboard();
  const navigate = useOptionalNavigate();

  const [detail, setDetail] = useState<WebGameDetail | null>(null);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [nonce, setNonce] = useState(0);
  const [starting, setStarting] = useState(false);
  const [confirmingAdult, setConfirmingAdult] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  const favourites = useWebGameFavourites();
  const hiddenState = useWebGameHidden();
  const gameKey = game ? `${game.source}:${game.id}` : null;
  const isFavourite = gameKey ? favourites.isFavourite(gameKey) : false;
  const isHidden = gameKey
    ? isHiddenKey(hiddenState.hiddenKeys, gameKey)
    : false;

  useEffect(() => {
    if (!game) {
      setDetail(null);
      setDetailKey(null);
      setFailure(null);
      setLoading(false);
      setLightboxIndex(null);
      setConfirmingAdult(false);
      setLinkCopied(false);
      return;
    }

    let cancelled = false;
    setDetail(null);
    setDetailKey(null);
    setFailure(null);
    setLightboxIndex(null);
    setLoading(true);
    setStarting(false);
    setConfirmingAdult(false);
    setLinkCopied(false);

    // Spawn has no id-addressable detail endpoint: the page URL learned from
    // the feed is what tells the adapter which game page to read.
    invoke<WebGameDetail>("fetch_webgame_detail", {
      source: game.source,
      id: game.id,
      ...(game.source === "spawn" ? { pageUrl: game.url } : {}),
      // Only explicit retries bypass the detail cache; first opens stay cheap.
      ...(nonce > 0 ? { refresh: true } : {}),
    })
      .then((value) => {
        if (cancelled) return;
        setDetail(value);
        setDetailKey(`${game.source}:${game.id}`);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFailure(toFailure(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [game, nonce]);

  // Escape closes the screenshot lightbox without also closing the modal: the
  // shell listens on document (bubble), so intercept in the capture phase.
  useEffect(() => {
    if (lightboxIndex === null) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setLightboxIndex(null);
    };

    document.addEventListener("keydown", closeOnEscape, true);
    return () => document.removeEventListener("keydown", closeOnEscape, true);
  }, [lightboxIndex]);

  // The effect clears `detail` after the new game paints, so ignore a detail
  // row that still belongs to the previously opened game during navigation.
  const currentKey = game ? `${game.source}:${game.id}` : null;
  const readyDetail =
    detail && currentKey !== null && detailKey === currentKey ? detail : null;
  const view: WebGameSummary | null = readyDetail ?? game;
  const isSpawn = view?.source === "spawn";
  // Spawn's page refuses framing (`embeddable` is false) but the player window
  // opens it top-level, so a resolved play URL is what makes it playable.
  const playable = readyDetail
    ? isSpawn
      ? Boolean(readyDetail.playUrl) || readyDetail.playable
      : readyDetail.embeddable
    : Boolean(game?.playable);
  const detailPending = loading && !readyDetail;
  const adult = (view?.minAge ?? 0) >= 18;
  const spawnPlayUrl = readyDetail?.playUrl ?? (view ? `${view.url}/play` : null);
  const detailExtras = readyDetail as (WebGameDetail & DetailExtras) | null;
  const summaryExtras = view as (WebGameSummary & SummaryExtras) | null;
  // Explicit backend mode wins; older payloads fall back to the legacy
  // embeddable/playable derivation so framed and Spawn games still play.
  const playMode: PlayMode =
    detailExtras?.playMode ??
    summaryExtras?.playMode ??
    (playable ? (isSpawn ? "top-level" : "framed") : "none");
  const isExternal = playMode === "external";
  const technology =
    detailExtras?.technology ?? summaryExtras?.technology ?? null;
  const stale = detailExtras?.stale ?? false;

  const play = useCallback(async () => {
    if (!game || !view) return;
    setStarting(true);
    try {
      const resolvedPlayUrl =
        readyDetail?.playUrl ?? `${view.url}/play`;
      await invoke("open_webgame_player", {
        source: game.source,
        gameId: game.id,
        title: game.title,
        pageUrl: game.url,
        ...(game.source === "spawn" ? { playUrl: resolvedPlayUrl } : {}),
      });
      rememberWebGamePlayed(game);
    } catch (err) {
      showToast(err instanceof Error ? err.message : t("webgames.playFailed"), "error");
    } finally {
      setStarting(false);
    }
  }, [game, readyDetail?.playUrl, showToast, t, view]);

  const requestPlay = useCallback(() => {
    if (adult) {
      setConfirmingAdult(true);
      return;
    }
    void play();
  }, [adult, play]);

  const openFullPage = useCallback(() => {
    if (!view) return;
    onClose();
    // Hand the page URL to the full page so a Spawn detail visit can resolve it
    // without having to read the feed cache first.
    navigate(`/webgames/${view.source}/${view.id}`, { webGameUrl: view.url });
  }, [navigate, onClose, view]);

  const toggleFavourite = useCallback(() => {
    if (view) favourites.toggle(view);
  }, [favourites, view]);

  const hideOrUnhide = useCallback(() => {
    if (!gameKey) return;
    if (isHidden) {
      hiddenState.unhide(gameKey);
      return;
    }
    hiddenState.hide(gameKey);
    onClose();
  }, [gameKey, hiddenState, isHidden, onClose]);

  const handleTagClick = useCallback(
    (label: string) => {
      const handler = onTagClick ?? onBrowseTag;
      if (handler) {
        handler(label);
        return;
      }
      void copyText(label);
    },
    [copyText, onBrowseTag, onTagClick],
  );

  const copyGameLink = useCallback(async () => {
    if (!view) return;
    const route = `/webgames/${view.source}/${view.id}`;
    const link =
      typeof window !== "undefined"
        ? `${window.location.origin}${window.location.pathname}#${route}`
        : route;
    const copied = await copyText(link);
    if (copied) {
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    }
  }, [copyText, view]);

  const openExternal = useCallback(() => {
    if (!view) return;
    onOpenUrl(isSpawn && spawnPlayUrl ? spawnPlayUrl : view.url);
  }, [isSpawn, onOpenUrl, spawnPlayUrl, view]);

  const switchTo = useCallback(
    (candidate: WebGameSummary) => {
      if (onSwitchGame) {
        onSwitchGame(candidate);
        return;
      }
      onClose();
      navigate(`/webgames/${candidate.source}/${candidate.id}`, {
        webGameUrl: candidate.url,
      });
    },
    [navigate, onClose, onSwitchGame],
  );

  const copyDiagnostics = useCallback(() => {
    if (!failure || !view) return;
    const portal = t(`webgames.source.${view.source}`);
    const diagnostics = [
      `source: ${view.source} (${portal})`,
      `id: ${view.id}`,
      `title: ${view.title}`,
      `url: ${view.url}`,
      `error: ${failure.message}`,
    ].join("\n");
    void copyText(diagnostics);
  }, [copyText, failure, t, view]);

  if (!view) return null;

  const portalName = t(`webgames.source.${view.source}`);
  const favouriteLabel = t(
    isFavourite ? "ports.favourite.remove" : "ports.favourite.add",
  );
  const failureHint = failure
    ? failure.rateLimited
      ? t("webgames.rateLimited", { source: portalName, seconds: 60 })
      : t("webgames.errorHint")
    : null;

  const year = view.releasedAt ? new Date(view.releasedAt).getFullYear() : null;
  const tags = readyDetail
    ? Array.from(new Set([...readyDetail.genres, ...readyDetail.tags]))
    : view.genres;
  // The merged feed sets `alsoOn` on the summary; a portal's detail payload
  // may omit it, so keep the summary copy when the detail row has none.
  const alsoOn = (readyDetail?.alsoOn ?? game?.alsoOn ?? []).filter(
    (source) => source !== view.source,
  );
  // Same-title copies on other portals, when a parent passes siblings or the
  // detail payload carries them; the source-only `alsoOn` list remains the
  // fallback (those become title-search buttons below).
  const switchCandidates = Array.from(
    new Map(
      [...(siblings ?? []), ...(detailExtras?.alsoOnGames ?? [])]
        .filter(
          (candidate) =>
            candidate.source !== view.source &&
            normalizeTitle(candidate.title) === normalizeTitle(view.title),
        )
        .map((candidate) => [
          `${candidate.source}:${candidate.id}`,
          candidate,
        ]),
    ).values(),
  );
  const author = view.author;
  const screenshots = readyDetail?.screenshots ?? [];
  const canPrev = canNavigate?.prev ?? true;
  const canNext = canNavigate?.next ?? true;

  return (
    <>
      <DealModalShell
        open={Boolean(game)}
        onClose={onClose}
        onNavigate={onNavigate}
        canNavigate={canNavigate}
        title={view.title}
        subtitle={
          author ? (
            <button
              type="button"
              className="webgame-tag"
              title={author}
              onClick={() => handleTagClick(author)}
            >
              {author}
            </button>
          ) : undefined
        }
        image={view.coverUrl}
        tint={webGameTint(view.source)}
        badges={
          <>
            <span className="webgame-modal__source">{portalName}</span>
            {view.minAge !== undefined && view.minAge >= 18 && (
              <span className="deals-tile__badge deals-tile__badge--mature">
                {t("webgames.adultBadge")}
              </span>
            )}
            {stale && readyDetail && (
              <span className="webgame-modal__also">{t("webgames.showingCachedInfo")}</span>
            )}
            {technology && (
              <span className="webgame-modal__also">{technology}</span>
            )}
            {switchCandidates.length > 0 ? (
              <span className="webgame-modal__also">
                {t("webgames.alsoOn", {
                  sources: switchCandidates
                    .map((candidate) => t(`webgames.source.${candidate.source}`))
                    .join(", "),
                })}
                {switchCandidates.map((candidate) => (
                  <button
                    key={`${candidate.source}:${candidate.id}`}
                    type="button"
                    className="webgame-tag"
                    onClick={() => switchTo(candidate)}
                  >
                    {t(`webgames.source.${candidate.source}`)}
                  </button>
                ))}
              </span>
            ) : (
              alsoOn.length > 0 && (
                <span className="webgame-modal__also">
                  {alsoOn.map((source) => (
                    <button
                      key={source}
                      type="button"
                      className="webgame-tag"
                      title={`${view.title} — ${t(`webgames.source.${source}`)}`}
                      onClick={() => handleTagClick(view.title)}
                    >
                      {t(`webgames.source.${source}`)}
                    </button>
                  ))}
                </span>
              )
            )}
          </>
        }
        stats={
          <>
            {view.rating !== null && (
              <DealModalStat
                label={t("webgames.rating")}
                value={view.rating.toFixed(1)}
                hint={
                  view.ratingCount ? t("webgames.ratings", { count: view.ratingCount }) : undefined
                }
                tone="accent"
              />
            )}
            {view.likes !== undefined && view.likes > 0 && (
              <DealModalStat label={t("webgames.likes")} value={formatNumber(view.likes)} />
            )}
            {view.plays !== null && view.plays > 0 && (
              <DealModalStat label={t("webgames.playsShort")} value={formatNumber(view.plays)} />
            )}
            {year !== null && <DealModalStat label={t("webgames.released")} value={year} />}
          </>
        }
        footerLeft={
          <div className="webgame-modal__actions">
            {onNavigate && (
              <div className="webgame-modal__nav">
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  disabled={!canPrev}
                  aria-label={t("webgames.prevGame")}
                  title={t("webgames.prevGame")}
                  leftIcon={<ChevronLeft size={16} />}
                  onClick={() => onNavigate(-1)}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  disabled={!canNext}
                  aria-label={t("webgames.nextGame")}
                  title={t("webgames.nextGame")}
                  leftIcon={<ChevronRight size={16} />}
                  onClick={() => onNavigate(1)}
                />
              </div>
            )}

            <Button
              variant="ghost"
              size="md"
              leftIcon={<Maximize2 size={15} />}
              onClick={openFullPage}
            >
              {t("webgames.openPage")}
            </Button>

            <Button
              variant="secondary"
              size="md"
              leftIcon={<ExternalLink size={15} />}
              onClick={() => onOpenUrl(view.url)}
            >
              {t("webgames.openPortal")}
            </Button>

            {isSpawn && spawnPlayUrl && (
              <Button
                variant="secondary"
                size="md"
                leftIcon={<Globe size={15} />}
                onClick={() => onOpenUrl(spawnPlayUrl)}
              >
                {t("webgames.openInBrowser")}
              </Button>
            )}

            <Button
              variant="ghost"
              size="md"
              iconOnly
              active={isFavourite}
              aria-pressed={isFavourite}
              aria-label={favouriteLabel}
              title={favouriteLabel}
              onClick={toggleFavourite}
              leftIcon={<Star size={16} fill={isFavourite ? "currentColor" : "none"} />}
            />

            <Button
              variant="ghost"
              size="md"
              iconOnly
              active={linkCopied}
              aria-label={linkCopied ? t("common.copied") : t("webgames.copyLink")}
              title={linkCopied ? t("common.copied") : t("webgames.copyLink")}
              onClick={() => void copyGameLink()}
              leftIcon={
                linkCopied ? <Check size={16} /> : <Link2 size={16} />
              }
            />

            <Button
              variant="ghost"
              size="md"
              iconOnly
              active={isHidden}
              aria-pressed={isHidden}
              aria-label={t(isHidden ? "webgames.unhideThisGame" : "webgames.hideThisGame")}
              title={t(isHidden ? "webgames.unhideThisGame" : "webgames.hideThisGame")}
              onClick={hideOrUnhide}
              leftIcon={<EyeOff size={16} />}
            />
          </div>
        }
        footerRight={
          <Button
            variant="primary"
            size="md"
            leftIcon={
              isExternal ? <ExternalLink size={15} /> : <Play size={15} />
            }
            isLoading={starting}
            disabled={playMode === "none" || detailPending}
            title={
              playMode === "none" ? t("webgames.notPlayableHint") : undefined
            }
            onClick={isExternal ? openExternal : requestPlay}
          >
            {playMode === "none"
              ? t("webgames.notPlayable")
              : isExternal
                ? t("webgames.openPageShort")
                : t("webgames.play")}
          </Button>
        }
      >
        {detailPending && (
          <>
            <p className="webgame-modal__status" role="status">
              {t("webgames.loading")}
            </p>
            <DealModalSection title={t("webgames.about")}>
              <SkeletonText lines={4} />
            </DealModalSection>
            <DealModalSection title={t("webgames.tags")}>
              <div className="webgame-tags" aria-hidden="true">
                <Skeleton
                  shape="rect"
                  width="72px"
                  height="22px"
                  style={{ borderRadius: "999px" }}
                />
                <Skeleton
                  shape="rect"
                  width="96px"
                  height="22px"
                  style={{ borderRadius: "999px" }}
                />
                <Skeleton
                  shape="rect"
                  width="64px"
                  height="22px"
                  style={{ borderRadius: "999px" }}
                />
              </div>
            </DealModalSection>
            <DealModalSection title={t("webgames.screenshots")}>
              <div className="webgame-shots" aria-hidden="true">
                <Skeleton shape="rect" height="120px" />
                <Skeleton shape="rect" height="120px" />
              </div>
            </DealModalSection>
          </>
        )}

        {failure && (
          <div className="webgame-error webgame-modal__error" role="alert">
            <h3 className="webgame-error__title">{t("webgames.errorTitle")}</h3>
            <p className="webgame-error__hint">{failureHint}</p>
            <p className="webgame-error__meta">
              <span className="webgame-modal__source">{portalName}</span>
              <span>{view.title}</span>
            </p>
            <div className="webgame-error__actions">
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<Copy size={14} />}
                onClick={copyDiagnostics}
              >
                {t("ports.error.copyDetails")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<RefreshCw size={14} />}
                onClick={() => {
                  setFailure(null);
                  setLoading(true);
                  setNonce((value) => value + 1);
                }}
              >
                {t("common.retry")}
              </Button>
            </div>
            <details className="webgame-error__details">
              <summary>{t("common.details")}</summary>
              <pre>{failure.message}</pre>
            </details>
          </div>
        )}

        {!loading && !failure && readyDetail?.descriptionHtml ? (
          <DealModalSection title={t("webgames.about")}>
            <div
              className="webgame-description"
              /* Portal HTML passes through the shared allowlist sanitizer. */
              dangerouslySetInnerHTML={{
                __html: sanitizeRichHtml(readyDetail.descriptionHtml),
              }}
            />
          </DealModalSection>
        ) : !loading && !failure && view.blurb ? (
          <DealModalSection title={t("webgames.about")}>
            <p className="webgame-description">{view.blurb}</p>
          </DealModalSection>
        ) : null}

        {!loading && tags.length > 0 && (
          <DealModalSection title={t("webgames.tags")}>
            <div className="webgame-tags">
              {tags.map((tag) => (
                <button
                  type="button"
                  className="webgame-tag"
                  key={tag}
                  onClick={() => handleTagClick(tag)}
                >
                  {tag}
                </button>
              ))}
            </div>
          </DealModalSection>
        )}

        {!loading && screenshots.length > 0 && (
          <DealModalSection title={t("webgames.screenshots")}>
            <div className="webgame-shots">
              {screenshots.map((url, index) => (
                <button
                  key={`${url}-${index}`}
                  type="button"
                  className="webgame-shot"
                  aria-label={t("screenshots.openAria", { n: index + 1 })}
                  onClick={() => setLightboxIndex(index)}
                >
                  <img src={url} alt="" loading="lazy" decoding="async" />
                </button>
              ))}
            </div>
          </DealModalSection>
        )}

        {!loading && !failure && playMode === "none" && (
          <p className="webgame-modal__note">{t("webgames.notPlayableHint")}</p>
        )}
      </DealModalShell>

      <ConfirmModal
        open={confirmingAdult}
        title={t("webgames.adultConfirmTitle")}
        message={t("webgames.adultConfirmBody", { game: view.title })}
        confirmLabel={t("webgames.adultConfirmAction")}
        confirmVariant="primary"
        onConfirm={() => {
          setConfirmingAdult(false);
          void play();
        }}
        onCancel={() => setConfirmingAdult(false)}
      />

      {screenshots.length > 0 && (
        <ImageLightbox
          images={screenshots}
          currentIndex={lightboxIndex ?? 0}
          isOpen={lightboxIndex !== null}
          onClose={() => setLightboxIndex(null)}
          onSelectIndex={setLightboxIndex}
          title={view.title}
        />
      )}
    </>
  );
}
