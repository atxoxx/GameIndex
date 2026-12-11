import { useEffect, useRef, type ReactNode } from "react";

import { Button } from "../../components/ui";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import { useLanguage } from "../../context/LanguageContext";
import type { StoreSyncProgress } from "../../types/storeSync";
import { formatRelative } from "../../utils/savesTime";
import { ChevronDownIcon } from "./settingsIcons";

export type IntegrationLastResult = "success" | "error" | "cancelled" | "syncing";
export type IntegrationHealth = "ok" | "attention" | "disconnected";

export interface AutosyncStatusLike {
  /** Scheduler stamp (`at`); seconds or milliseconds — normalised here. */
  at: number;
  ok: boolean;
}

function toMillis(value: number): number {
  if (!value || !Number.isFinite(value)) return 0;
  return value > 1_000_000_000_000 ? value : value * 1000;
}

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
  /** Connected account name shown in the collapsed header status line. */
  username?: string;
  /** Last sync timestamp (unix seconds or ms) shown relatively when collapsed. */
  lastSyncSec?: number;
  /** Outcome icon for the collapsed header (check / x / ⊘ / spinner). */
  lastResult?: IntegrationLastResult | null;
  /** 3-state health dot for the collapsed header + overview chips. */
  health?: IntegrationHealth;
  /** Last background auto-sync outcome, from `gamelib-autosync-status-<store>`. */
  autosyncStatus?: AutosyncStatusLike | null;
  /** Subtext under the description, only while expanded. */
  linkedSubtext?: ReactNode;
  /** Store is syncing but exposes no progress object — body shows a line. */
  syncing?: boolean;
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
  username,
  lastSyncSec,
  lastResult,
  health,
  autosyncStatus,
  linkedSubtext,
  syncing,
  children,
  dangerZone,
  open,
  onToggle,
  expandLabel,
  collapseLabel,
  helpArticle,
  helpHeading,
}: IntegrationTileProps) {
  const { t, language } = useLanguage();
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

  const lastSyncMs = lastSyncSec ? toMillis(lastSyncSec) : 0;
  const lastSyncRel = lastSyncMs > 0 ? formatRelative(lastSyncMs, language) : "";
  const resultIcon =
    lastResult === "syncing"
      ? "⟳"
      : lastResult === "success"
        ? "✓"
        : lastResult === "error"
          ? "✗"
          : lastResult === "cancelled"
            ? "⊘"
            : "";
  const resultWord =
    lastResult === "syncing"
      ? t("settings.integrations.syncing")
      : lastResult === "success"
        ? t("settingsPage.connected")
        : lastResult === "error"
          ? t("settings.sync.failed")
          : lastResult === "cancelled"
            ? t("storeSync.cancelled")
            : "";
  const healthWord =
    health === "attention"
      ? t("settings.integrations.needsAttention")
      : health === "ok"
        ? t("settingsPage.connected")
        : health === "disconnected"
          ? t("settings.integrations.chipDisconnected", { name: String(name ?? "") })
          : "";
  const statusLineTitle = [username ?? "", healthWord, lastSyncRel, resultWord]
    .filter(Boolean)
    .join(" · ");
  const showStatusLine = Boolean(username || lastSyncRel || resultIcon || health);
  const autosyncMs = autosyncStatus ? toMillis(autosyncStatus.at) : 0;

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
            {showStatusLine && (
              <span
                className="integration-tile-statusline"
                title={statusLineTitle || undefined}
                aria-hidden
              >
                {health && (
                  <span
                    className="integration-health-dot"
                    data-health={health}
                  />
                )}
                {username && (
                  <span className="integration-tile-username">{username}</span>
                )}
                {lastSyncRel && (
                  <span className="integration-tile-lastsync">{lastSyncRel}</span>
                )}
                {resultIcon && (
                  <span
                    className={`integration-tile-result-icon${lastResult === "syncing" ? " is-syncing" : ""}`}
                    data-result={lastResult ?? undefined}
                  >
                    {resultIcon}
                  </span>
                )}
              </span>
            )}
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
            {linkedSubtext && (
              <p className="integration-linked-subtext">{linkedSubtext}</p>
            )}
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
            {syncing && !progress && (
              <div className="sync-progress" role="status">
                <span className="sync-progress-label">
                  {t("settings.integrations.syncing")}
                </span>
              </div>
            )}
            {result}
            {lastSync}
            {autosyncStatus && autosyncMs > 0 && (
              <p
                className={`sync-result-time integration-autosync-chip${autosyncStatus.ok ? "" : " is-error"}`}
                title={formatRelative(autosyncMs, language)}
              >
                {autosyncStatus.ok ? "✓" : "✗"}{" "}
                {t("settings.integrations.autosyncLast", {
                  time: formatRelative(autosyncMs, language),
                })}
              </p>
            )}
            {children}
          </div>
        </div>
      )}
      {open && dangerZone}
    </div>
  );
}
