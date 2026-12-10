import { useEffect, useRef, type ReactNode } from "react";

import { Button } from "../../components/ui";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import { useLanguage } from "../../context/LanguageContext";
import type { StoreSyncProgress } from "../../types/storeSync";
import { ChevronDownIcon } from "./settingsIcons";

interface IntegrationTileProps {
  /** Brand class on the tile (`steam`, `epic`, `gog`, ...) + anchor id. */
  brand: string;
  id: string;
  icon: ReactNode;
  name: ReactNode;
  description: ReactNode;
  /** True when the account is connected / client detected. */
  connected: boolean;
  /** Small uppercase badge next to the title (connected / detected). */
  badgeLabel: ReactNode;
  /** Green status line ("Connected as X") or grey connect prompt. */
  status: ReactNode;
  /** Optional muted note under the status (auth notes). */
  note?: ReactNode;
  /** Primary + secondary action buttons row. */
  actions: ReactNode;
  /** Optional sync-result banner. */
  result?: ReactNode;
  /** Optional "Last sync" line. */
  lastSync?: ReactNode;
  /** Live sync progress (null/undefined when the store is idle). */
  progress?: StoreSyncProgress | null;
  /** Abort the running sync; the Cancel button shows only when provided. */
  onCancelSync?: () => void;
  /** Extra controls (toggles / forms) below the actions. */
  children?: ReactNode;
  /** Bottom danger strip (disconnect) — only when connected. */
  dangerZone?: ReactNode;
  /** Whether the tile body is expanded. */
  open: boolean;
  onToggle: () => void;
  /** Screen-reader labels for the header toggle. */
  expandLabel?: string;
  collapseLabel?: string;
  /** Docs article id for the contextual "?" help button beside the header. */
  helpArticle?: string;
  /** Optional in-article heading slug for the help button's deep link. */
  helpHeading?: string;
}

/**
 * IntegrationTile — the collapsible shell every store tile is built
 * from. The header (brand icon, name, badge, description) is a toggle
 * button: collapsed tiles show only the header so the six integrations
 * read as a scannable list; expanding reveals status, actions, forms
 * and the optional danger zone.
 */
export default function IntegrationTile({
  brand,
  id,
  icon,
  name,
  description,
  connected,
  badgeLabel,
  status,
  note,
  actions,
  result,
  lastSync,
  progress,
  onCancelSync,
  children,
  dangerZone,
  open,
  onToggle,
  expandLabel,
  collapseLabel,
  helpArticle,
  helpHeading,
}: IntegrationTileProps) {
  const { t } = useLanguage();
  const headerRef = useRef<HTMLButtonElement>(null);
  const tileRef = useRef<HTMLDivElement>(null);
  const prevOpenRef = useRef(open);
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (wasOpen && !open) {
      const active = document.activeElement;
      const focusWasInside =
        !active ||
        active === document.body ||
        (tileRef.current?.contains(active) ?? false);
      if (focusWasInside) headerRef.current?.focus();
    }
  }, [open]);

  const progressLabel = progress
    ? progress.total > 0
      ? t("storeSync.progress", {
          phase: t(`storeSync.phase.${progress.phase}`),
          completed: progress.completed,
          total: progress.total,
        })
      : t(`storeSync.phase.${progress.phase}`)
    : "";
  const progressPercent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;

  return (
    <div
      ref={tileRef}
      className={`integration-tile ${brand}${open ? "" : " is-collapsed"}`}
      id={id}
      data-connected={connected || undefined}
    >
      <div className="integration-tile-head">
        <button
          ref={headerRef}
          type="button"
          className="integration-tile-toggle"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={open ? collapseLabel : expandLabel}
        >
          <span className="integration-tile-icon" aria-hidden>
            {icon}
          </span>
          <span className="integration-tile-info">
            <span className="integration-tile-name-row">
              <span className="integration-tile-name">{name}</span>
              {connected && (
                <span className="integration-badge active">{badgeLabel}</span>
              )}
            </span>
            <span className="integration-tile-desc">{description}</span>
          </span>
          <span
            className={`integration-tile-chevron${open ? " open" : ""}`}
            aria-hidden
          >
            <ChevronDownIcon />
          </span>
        </button>
        {helpArticle && (
          <span className="integration-tile-help">
            <DocsHelpButton articleId={helpArticle} headingSlug={helpHeading} />
          </span>
        )}
      </div>

      {open && (
        <div className="integration-tile-body-wrap">
          <div className="integration-tile-body">
            {status}
            {note && <p className="auth-note">{note}</p>}
            <div className="integration-tile-actions">{actions}</div>
            {progress && (
              <div className="sync-progress">
                <div className="sync-progress-head">
                  <span className="sync-progress-label">{progressLabel}</span>
                  {onCancelSync && (
                    <Button variant="secondary" size="sm" onClick={() => onCancelSync()}>
                      {t("storeSync.cancel")}
                    </Button>
                  )}
                </div>
                <div
                  className="sync-progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={progress.total || 1}
                  aria-valuenow={progress.completed}
                  aria-label={progressLabel}
                  hidden={progress.total <= 0}
                >
                  <span
                    className="sync-progress-fill"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
                {progress.current && (
                  <span className="sync-progress-current">{progress.current}</span>
                )}
              </div>
            )}
            {result}
            {lastSync}
            {children}
          </div>
        </div>
      )}
      {open && dangerZone}
    </div>
  );
}
