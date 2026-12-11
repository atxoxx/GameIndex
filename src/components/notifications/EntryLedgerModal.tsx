import type { ReactNode } from "react";
import { DetailDrawer } from "../ui/DetailDrawer";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime } from "../../utils/localeFormat";
import type {
  EntryDetailFact,
  EntryDetailTimelineItem,
  EntryDetailTone,
} from "../../utils/entryDetail";

export interface EntryLedgerAction {
  key: string;
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: "default" | "primary" | "danger";
}

/** One notification or one background task, normalized for the ledger. */
export interface EntryLedgerEntry {
  id: string;
  /** Feature area ("Store sync", "Metadata", …). */
  eyebrow?: string;
  title: string;
  description?: string;
  tone?: EntryDetailTone;
  /** Localized tone/status word rendered as a badge. */
  toneLabel?: string;
  facts: EntryDetailFact[];
  timeline: EntryDetailTimelineItem[];
  error?: string;
  actions?: EntryLedgerAction[];
}

export interface EntryLedgerModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  entries: EntryLedgerEntry[];
  /** Shown when the list became empty (all entries dismissed). */
  emptyLabel: string;
}

/**
 * Global detail view for one centre: every notification or every task in a
 * single scrolling dialog.
 *
 * Replaces a per-row "Details" button: one button in the panel header opens
 * this ledger, and each entry shows its facts, error and lifecycle timeline
 * with its own actions. The dialog itself comes from `DetailDrawer` (centered,
 * focus-trapped, Escape/backdrop close, focus restored to the opener).
 */
export function EntryLedgerModal({
  open,
  onClose,
  title,
  entries,
  emptyLabel,
}: EntryLedgerModalProps) {
  const { t, language } = useLanguage();

  // DetailDrawer renders nothing while closed, but the children JSX is
  // evaluated by the caller either way — building elements for every entry
  // (facts, timelines, actions) on each parent render while the ledger is
  // shut is pure waste, so only materialize the list when open.
  const body = (
    <>
      {entries.length === 0 ? (
        <p className="entry-detail__empty">{emptyLabel}</p>
      ) : (
        <ol className="entry-ledger__list">
          {entries.map((entry) => (
            <li key={entry.id} className="entry-ledger__entry" data-tone={entry.tone}>
              <header className="entry-ledger__head">
                <div className="entry-ledger__titles">
                  {entry.eyebrow && (
                    <span className="entry-ledger__eyebrow">{entry.eyebrow}</span>
                  )}
                  <h3 className="entry-ledger__title">{entry.title}</h3>
                </div>
                {entry.tone && entry.toneLabel && (
                  <span className="entry-detail__badge" data-tone={entry.tone}>
                    {entry.toneLabel}
                  </span>
                )}
              </header>

              {entry.description && (
                <p className="entry-ledger__description">{entry.description}</p>
              )}

              {entry.facts.length > 0 && (
                <dl className="entry-detail__facts">
                  {entry.facts.map((fact) => (
                    <div className="entry-detail__fact" key={fact.label}>
                      <dt>{fact.label}</dt>
                      <dd>{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              )}

              {entry.error && <p className="entry-ledger__error">{entry.error}</p>}

              <section className="entry-detail__section">
                <h4 className="entry-detail__heading">{t("entryDetail.timeline")}</h4>
                {entry.timeline.length === 0 ? (
                  <p className="entry-detail__empty">{t("entryDetail.emptyTimeline")}</p>
                ) : (
                  <ol className="entry-detail__timeline">
                    {entry.timeline.map((item, index) => (
                      <li
                        key={`${item.at}-${item.label}-${index}`}
                        className="entry-detail__event"
                        data-tone={item.tone ?? "neutral"}
                      >
                        <span className="entry-detail__event-dot" aria-hidden="true" />
                        <div className="entry-detail__event-body">
                          <div className="entry-detail__event-head">
                            <span className="entry-detail__event-label">{item.label}</span>
                            <time
                              className="entry-detail__event-time"
                              dateTime={new Date(item.at).toISOString()}
                            >
                              {formatDateTime(item.at, language)}
                            </time>
                          </div>
                          {item.detail && (
                            <p className="entry-detail__event-detail">{item.detail}</p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              {entry.actions && entry.actions.length > 0 && (
                <div className="entry-detail__actions">
                  {entry.actions.map((action) => (
                    <button
                      key={action.key}
                      type="button"
                      className={[
                        "entry-detail__action",
                        action.variant === "primary" ? "entry-detail__action--primary" : "",
                        action.variant === "danger" ? "entry-detail__action--danger" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      onClick={action.onClick}
                      disabled={action.disabled}
                    >
                      {action.icon}
                      {action.label}
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );

  return (
    <DetailDrawer
      open={open}
      onClose={onClose}
      title={title}
      closeLabel={t("common.close")}
      className="entry-ledger"
    >
      {open ? body : null}
    </DetailDrawer>
  );
}
