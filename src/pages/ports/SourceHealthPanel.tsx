import { memo, useEffect, useId, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Rss,
} from "lucide-react";

import { Button } from "../../components/ui/Button";
import { useLanguage } from "../../context/LanguageContext";
import type {
  PortSourceId,
  PortSourceSummary,
  PortsCatalog,
} from "../../types/port";
import { formatDate } from "./portFormat";
import "./SourceHealthPanel.css";

interface SourceHealthPanelProps {
  /** Per-source health from the merged catalog. */
  sources: PortSourceSummary[];
  /** True while the page's full catalog refresh (or the first sync) runs. */
  refreshing: boolean;
  /** Adopt the catalog returned by a single-source retry. */
  onCatalog: (catalog: PortsCatalog) => void;
}

interface RetryFailure {
  id: PortSourceId;
  message: string;
}

/**
 * Per-source health for the merged ports catalog.
 *
 * The merged catalog remembers how each source's last fetch went; this panel
 * surfaces that (name, row count, sync date, ok/failed) and can re-fetch one
 * source without rebuilding the other four. It is collapsible so the grid
 * stays the page's focus, and the open state lives in component state.
 */
function SourceHealthPanel({
  sources,
  refreshing,
  onCatalog,
}: SourceHealthPanelProps) {
  const { t, language } = useLanguage();
  const bodyId = useId();
  const [open, setOpen] = useState(false);
  const [retryingId, setRetryingId] = useState<PortSourceId | null>(null);
  const [failure, setFailure] = useState<RetryFailure | null>(null);

  const healthy = sources.filter((source) => source.ok).length;
  const retrying = retryingId !== null;
  const failedSources = useMemo(
    () => sources.filter((source) => !source.ok),
    [sources],
  );
  const failedNames = failedSources.map((source) => source.name).join(", ");

  // Auto-expand when any source failed/degraded so the failure is visible
  // without hunting for the panel; the user can still collapse it after.
  useEffect(() => {
    if (failedSources.length > 0) setOpen(true);
  }, [failedSources.length]);

  const retry = async (source: PortSourceSummary) => {
    if (refreshing || retrying) return;
    setRetryingId(source.id);
    setFailure(null);
    try {
      const next = await invoke<PortsCatalog>("refresh_ports_catalog", {
        force: true,
        sources: [source.id],
      });
      if (next && Array.isArray(next.projects)) onCatalog(next);
    } catch (error) {
      setFailure({ id: source.id, message: String(error) });
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <section className="ports-health" aria-label={t("ports.health.title")}>
      <button
        type="button"
        className="ports-health__head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="ports-health__heading">
          <Rss size={15} aria-hidden="true" />
          <span className="ports-health__title">{t("ports.health.title")}</span>
          <span className="ports-health__summary">
            {t("ports.health.summary", { ok: healthy, total: sources.length })}
          </span>
          {failedSources.length > 0 ? (
            <span className="ports-health__failed-names" title={failedNames}>
              {failedNames}
            </span>
          ) : null}
        </span>
        {open ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </button>

      <div id={bodyId} hidden={!open}>
        <ul className="ports-health__list">
          {sources.map((source) => {
            const lastSync =
              Number.isFinite(source.fetchedAt) && source.fetchedAt > 0
                ? formatDate(new Date(source.fetchedAt).toISOString(), language)
                : null;
            const message =
              failure?.id === source.id ? failure.message : source.error ?? null;
            return (
              <li
                key={source.id}
                className={`ports-health__row${source.ok ? "" : " is-failed"}`}
              >
                <div className="ports-health__row-head">
                  <span className="ports-health__name">{source.name}</span>
                  <span
                    className={`ports-health__badge${source.ok ? " is-ok" : " is-failed"}`}
                  >
                    {source.ok ? (
                      <CheckCircle2 size={12} aria-hidden="true" />
                    ) : (
                      <AlertTriangle size={12} aria-hidden="true" />
                    )}
                    {source.ok ? t("ports.health.healthy") : t("ports.health.failed")}
                  </span>
                </div>
                <div className="ports-health__meta">
                  <span>{t("ports.health.count", { count: source.count })}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t("ports.health.lastSync", { date: lastSync ?? "—" })}
                  </span>
                </div>
                {message ? (
                  <p className="ports-health__error" role="alert">
                    {message}
                  </p>
                ) : null}
                <div className="ports-health__actions">
                  <Button
                    variant="ghost"
                    size="sm"
                    leftIcon={<RefreshCw size={13} />}
                    isLoading={retryingId === source.id}
                    disabled={refreshing || retrying}
                    onClick={() => void retry(source)}
                  >
                    {t("ports.health.retry")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** Memoised: the page re-renders on every keystroke/sync tick, the panel's
 *  inputs (catalog sources, refreshing flag, stable retry callback) rarely change. */
export default memo(SourceHealthPanel);
