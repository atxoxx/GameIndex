import { useEffect, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import type { WebGameSource } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { formatDate, formatNumber } from "../../utils/localeFormat";
import { formatRelative } from "../../utils/savesTime";
import { useWebGamePortalStatuses } from "../../pages/deals/webGameStatus";

interface WebGamesSourceHealthProps {
  onRetry: (source: WebGameSource) => void;
  onRefreshAll: () => void;
  /** Portals whose Retry can actually run from the current view (the one in
   *  view, or all four while the merged view is open). */
  retryable?: WebGameSource[];
}

/**
 * Collapsible portal health strip for the Web games group.
 *
 * Collapsed by default: the useful state is one line ("3 of 5 portals OK") and
 * the per-portal fetch date/error is diagnostic detail. It auto-expands when
 * any portal has failed or is serving stale results. The statuses come from
 * the shared store, so this reads the same state the single-portal feed and
 * the merged view publish.
 */
export default function WebGamesSourceHealth({
  onRetry,
  onRefreshAll,
  retryable,
}: WebGamesSourceHealthProps) {
  const { t, language } = useLanguage();
  const [open, setOpen] = useState(false);
  const statuses = useWebGamePortalStatuses();

  // Only portals that were actually fetched (answered or failed) count toward
  // the total; a fresh visit where nothing has been fetched yet must not read
  // as "0 of 5 portals OK".
  const fetched = statuses.filter(
    (status) => status.fetchedAt !== null || Boolean(status.error),
  );
  const total = fetched.length;
  const ok = fetched.filter((status) => !status.error && status.fetchedAt !== null).length;
  const failed = statuses.filter((status) => Boolean(status.error)).length;
  const degraded = failed > 0 || statuses.some((status) => status.stale);

  // Surface which portal failed (or went stale) without a click.
  useEffect(() => {
    if (degraded) setOpen(true);
  }, [degraded]);
  const loading = statuses.some((status) => status.loading);
  // "Refresh all" only makes sense when every portal is in scope (the merged
  // view); the single-portal view retries its own portal from the row button.
  const showRefreshAll = !retryable || retryable.length > 1;

  return (
    <section className={`webgames-health${failed > 0 ? " has-failures" : ""}`}>
      <button
        type="button"
        className="webgames-health__head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="webgames-health__heading">
          <span className="webgames-health__title">{t("webgames.health.title")}</span>
          <span
            className={`webgames-health__summary${failed > 0 ? " is-degraded" : ""}`}
          >
            <span className="webgames-health__summary-dot" aria-hidden="true" />
            {t("webgames.health.summary", { ok, total })}
          </span>
        </span>
        {loading && <span className="webgames-health__spinner" aria-hidden="true" />}
        <ChevronDown
          size={14}
          className={`webgames-health__chevron${open ? " is-open" : ""}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="webgames-health__rows">
          {statuses.map((status) => {
            const canRetry = retryable ? retryable.includes(status.source) : true;
            const absolute =
              status.fetchedAt !== null
                ? t("webgames.health.fetched", {
                    date: formatDate(status.fetchedAt, language),
                  })
                : null;
            const relative =
              status.fetchedAt !== null
                ? formatRelative(status.fetchedAt, language)
                : null;
            return (
              <div
                key={status.source}
                className={`webgames-health__row${status.error ? " has-error" : ""}`}
              >
                <span
                  className={`webgames-health__dot${
                    status.error
                      ? " is-error"
                      : status.loading
                        ? " is-loading"
                        : status.fetchedAt !== null
                          ? " is-ok"
                          : " is-idle"
                  }`}
                  aria-hidden="true"
                />
                <span className="webgames-health__source">
                  {t(`webgames.source.${status.source}`)}
                </span>
                <span className="webgames-health__count">
                  <strong>{formatNumber(status.count, language)}</strong>
                  {status.total !== null && status.total > status.count
                    ? ` / ${formatNumber(status.total, language)}`
                    : ""}
                </span>
                <span
                  className="webgames-health__when"
                  title={absolute ?? undefined}
                >
                  {relative ?? "—"}
                </span>
                {status.stale && (
                  <span className="webgames-health__badge">{t("webgames.cached")}</span>
                )}
                {canRetry && (
                  <button
                    type="button"
                    className={`webgames-health__retry${
                      status.error || status.stale ? " is-visible" : ""
                    }`}
                    onClick={() => onRetry(status.source)}
                    disabled={status.loading}
                    title={t("webgames.health.retry")}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    {t("webgames.health.retry")}
                  </button>
                )}
                {status.error && (
                  <span className="webgames-health__error" title={status.error}>
                    {status.error}
                  </span>
                )}
              </div>
            );
          })}

          {showRefreshAll && (
            <div className="webgames-health__foot">
              <button
                type="button"
                className="webgames-health__retry"
                onClick={onRefreshAll}
                disabled={loading}
              >
                <RefreshCw size={12} aria-hidden="true" />
                {t("deals.refreshAll")}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
