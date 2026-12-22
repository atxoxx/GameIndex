import { memo, useCallback, useMemo, useState } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { gameDisplayName, type Game, type GameSession } from "../../types/game";
import type { ActivityRange } from "../../utils/activity/range";
import {
  JOURNAL_EVENT_TYPES,
  buildJournalEvents,
  readJournalLastSeen,
  summarizeJournalEvents,
  writeJournalLastSeen,
  type JournalEvent,
  type JournalEventIcon,
  type JournalEventType,
  type JournalNoteLike,
} from "../../utils/activity/journal";
import { EmptyState, GameThumbnail } from "../../components/activity";
import * as Icons from "../../components/activity/Icons";
import { Button } from "../../components/ui";
import "../../styles/activity-journal.css";

export interface ActivityJournalTabProps {
  /** Range + source + game scoped sessions. */
  sessions: GameSession[];
  /** Same source + game scope ignoring the date range (for first plays/records). */
  historySessions?: GameSession[];
  games: Game[];
  notes?: Record<string, JournalNoteLike | undefined>;
  range: ActivityRange;
  scope?: "all" | "game";
  rangeLabel?: string;
  onInspectSession?: (sessionId: string) => void;
  onOpenGame?: (gameId: string) => void;
  onOpenDay?: (day: string) => void;
  onLogSession?: () => void;
}

const EMPTY_NOTES: Record<string, JournalNoteLike | undefined> = {};
const PAGE_SIZE = 80;

const TYPE_LABEL_KEYS: Record<JournalEventType, string> = {
  session: "activityJournal.filter.session",
  milestone: "activityJournal.filter.milestone",
  record: "activityJournal.filter.record",
  note: "activityJournal.filter.note",
  game: "activityJournal.filter.game",
};

function formatDayLabel(day: string, language: string): string {
  const date = new Date(`${day}T12:00:00`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString(language, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

interface DecoratedJournalEvent {
  event: JournalEvent;
  title: string;
  description: string;
  searchable: string;
  time: string;
  game?: Game;
  gameName: string;
}

function EventGlyph({ icon }: { icon: JournalEventIcon }) {
  switch (icon) {
    case "session":
      return <Icons.Play size={14} />;
    case "firstPlay":
      return <Icons.Gamepad2 size={14} />;
    case "status":
      return <Icons.Check size={14} />;
    case "milestone":
      return <Icons.Award size={14} />;
    case "record":
      return <Icons.Trophy size={14} />;
    case "note":
      return <Icons.FileText size={14} />;
    case "tags":
      return <Icons.Tag size={14} />;
    default:
      return <Icons.Play size={14} />;
  }
}

/**
 * Chronological activity feed for the current page scope. Rows are grouped by
 * local day, newest first, and rendered in batches so multi-year histories
 * stay responsive.
 */
export function ActivityJournalTab({
  sessions,
  historySessions,
  games,
  notes,
  range,
  scope = "all",
  rangeLabel,
  onInspectSession,
  onOpenGame,
  onOpenDay,
  onLogSession,
}: ActivityJournalTabProps) {
  const { t, language } = useLanguage();
  const [typeFilter, setTypeFilter] = useState<"all" | JournalEventType>("all");
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [lastSeen, setLastSeen] = useState<number>(() => {
    const stored = readJournalLastSeen();
    if (stored !== null) return stored;
    const now = Date.now();
    writeJournalLastSeen(now);
    return now;
  });

  const history = historySessions ?? sessions;
  const noteMap = notes ?? EMPTY_NOTES;
  const gameById = useMemo(() => new Map(games.map((game) => [game.id, game])), [games]);

  const { key: rangeKey, startDate: rangeStart, endDate: rangeEnd } = range;
  const events = useMemo(
    () =>
      buildJournalEvents({
        sessions,
        historySessions: history,
        games,
        notes: noteMap,
        range: { key: rangeKey, startDate: rangeStart, endDate: rangeEnd },
        language,
        scope,
      }),
    [sessions, history, games, noteMap, rangeKey, rangeStart, rangeEnd, language, scope],
  );

  const summary = useMemo(() => summarizeJournalEvents(events), [events]);

  const decorated = useMemo<DecoratedJournalEvent[]>(() => {
    const timeFormat = new Intl.DateTimeFormat(language, {
      hour: "2-digit",
      minute: "2-digit",
    });
    const unknownGame = t("activityDash.unknownGame");
    return events.map((event) => {
      const params = event.statusKey
        ? { ...event.params, status: t(event.statusKey) }
        : event.params;
      const title = t(event.titleKey, params);
      const description = t(event.descriptionKey, params);
      const searchable = `${title} ${description} ${event.gameName} ${params.tags ?? ""}`
        .toLocaleLowerCase(language);
      const date = new Date(event.timestamp);
      const time = Number.isNaN(date.getTime()) ? "" : timeFormat.format(date);
      const game = event.gameId ? gameById.get(event.gameId) : undefined;
      const gameName = game
        ? gameDisplayName(game)
        : event.gameName || unknownGame;
      return { event, title, description, searchable, time, game, gameName };
    });
  }, [events, t, language, gameById]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase(language);
    return decorated.filter((item) => {
      if (typeFilter !== "all" && item.event.type !== typeFilter) return false;
      if (!needle) return true;
      return item.searchable.includes(needle);
    });
  }, [decorated, typeFilter, query, language]);

  const visible = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);
  const groups = useMemo(() => {
    const map = new Map<string, DecoratedJournalEvent[]>();
    for (const item of visible) {
      const list = map.get(item.event.day);
      if (list) list.push(item);
      else map.set(item.event.day, [item]);
    }
    return Array.from(map.entries());
  }, [visible]);

  const dayLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const [day] of groups) map.set(day, formatDayLabel(day, language));
    return map;
  }, [groups, language]);

  const newCount = useMemo(
    () => events.reduce((count, event) => count + (event.timestamp > lastSeen ? 1 : 0), 0),
    [events, lastSeen],
  );
  const newBadgeLabel = t("activityJournal.newBadge");

  const handleMarkSeen = useCallback(() => {
    const now = Date.now();
    writeJournalLastSeen(now);
    setLastSeen(now);
  }, []);

  const handleTypeChange = useCallback((next: "all" | JournalEventType) => {
    setTypeFilter(next);
    setVisibleCount(PAGE_SIZE);
  }, []);

  const handleQueryChange = useCallback((next: string) => {
    setQuery(next);
    setVisibleCount(PAGE_SIZE);
  }, []);

  const handleOpenEvent = useCallback(
    (event: JournalEvent) => {
      if (event.sessionId && onInspectSession) {
        onInspectSession(event.sessionId);
        return;
      }
      if (event.gameId && onOpenGame) onOpenGame(event.gameId);
    },
    [onInspectSession, onOpenGame],
  );

  const eventCountLabel = (type: JournalEventType) => summary.counts[type];

  return (
    <div className="activity-journal">
      <header className="activity-journal__header">
        <div className="activity-journal__heading-group">
          <h2 className="activity-journal__heading">{t("activityJournal.heading")}</h2>
          <p className="activity-journal__subtitle">{t("activityJournal.subtitle")}</p>
        </div>
        <div className="activity-journal__header-stats">
          <span className="activity-journal__stat">
            {t("activityJournal.summary", { events: summary.total, days: summary.dayCount })}
          </span>
          {rangeLabel && <span className="activity-journal__range">{rangeLabel}</span>}
        </div>
      </header>

      <div className="activity-journal__toolbar">
        <div
          className="activity-journal__chips"
          role="group"
          aria-label={t("activityJournal.filterLabel")}
        >
          <button
            type="button"
            className={`activity-journal__chip${typeFilter === "all" ? " is-active" : ""}`}
            aria-pressed={typeFilter === "all"}
            onClick={() => handleTypeChange("all")}
          >
            {t("activityJournal.filter.all")}
            <span className="activity-journal__chip-count">{summary.total}</span>
          </button>
          {JOURNAL_EVENT_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              className={`activity-journal__chip${typeFilter === type ? " is-active" : ""}`}
              aria-pressed={typeFilter === type}
              onClick={() => handleTypeChange(type)}
            >
              {t(TYPE_LABEL_KEYS[type])}
              <span className="activity-journal__chip-count">{eventCountLabel(type)}</span>
            </button>
          ))}
        </div>

        <div className="activity-journal__search">
          <Icons.Search size={14} aria-hidden="true" />
          <input
            type="search"
            className="activity-journal__search-input"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            placeholder={t("activityJournal.searchPlaceholder")}
            aria-label={t("activityJournal.searchLabel")}
          />
          {query && (
            <button
              type="button"
              className="activity-journal__search-clear"
              onClick={() => handleQueryChange("")}
              aria-label={t("activityJournal.searchClear")}
            >
              <Icons.X size={13} />
            </button>
          )}
        </div>

        <div className="activity-journal__seen">
          {newCount > 0 && (
            <span className="activity-journal__new-count">
              <span className="activity-journal__dot" aria-hidden="true" />
              {t("activityJournal.newCount", { count: newCount })}
            </span>
          )}
          <Button
            variant="secondary"
            size="sm"
            type="button"
            onClick={handleMarkSeen}
            disabled={newCount === 0}
          >
            {t("activityJournal.markSeen")}
          </Button>
        </div>
      </div>

      {events.length === 0 ? (
        <EmptyState
          icon={<Icons.History size={22} />}
          title={t("activityJournal.emptyTitle")}
          hint={t("activityJournal.emptyHint")}
          action={
            onLogSession ? (
              <Button
                variant="primary"
                size="sm"
                type="button"
                leftIcon={<Icons.Plus size={14} />}
                onClick={onLogSession}
              >
                {t("activityWs.actions.logSession")}
              </Button>
            ) : undefined
          }
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Icons.Filter size={22} />}
          title={t("activityJournal.emptyFilterTitle")}
          hint={t("activityJournal.emptyFilterHint")}
          action={
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => {
                handleTypeChange("all");
                handleQueryChange("");
              }}
            >
              {t("activityJournal.clearFilters")}
            </Button>
          }
        />
      ) : (
        <div className="activity-journal__feed">
          {groups.map(([day, items]) => {
            const dayLabel = dayLabels.get(day) ?? day;
            return (
              <section key={day} className="activity-journal__day" aria-label={dayLabel}>
                <div className="activity-journal__day-head">
                  <h3 className="activity-journal__day-title">{dayLabel}</h3>
                  {onOpenDay && (
                    <button
                      type="button"
                      className="activity-journal__day-open"
                      onClick={() => onOpenDay(day)}
                    >
                      <Icons.Calendar size={12} aria-hidden="true" />
                      {t("activityJournal.openDay")}
                    </button>
                  )}
                </div>
                <div className="activity-journal__day-list">
                  {items.map((item) => (
                    <JournalEventRow
                      key={item.event.id}
                      item={item}
                      isNew={item.event.timestamp > lastSeen}
                      newBadgeLabel={newBadgeLabel}
                      onOpen={handleOpenEvent}
                    />
                  ))}
                </div>
              </section>
            );
          })}

          {filtered.length > visibleCount && (
            <div className="activity-journal__more">
              <Button
                variant="secondary"
                size="sm"
                type="button"
                onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
              >
                {t("activityJournal.loadMore")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const JournalEventRow = memo(function JournalEventRow({
  item,
  isNew,
  newBadgeLabel,
  onOpen,
}: {
  item: DecoratedJournalEvent;
  isNew: boolean;
  newBadgeLabel: string;
  onOpen: (event: JournalEvent) => void;
}) {
  const { event, title, description, time, game, gameName } = item;
  return (
    <button
      type="button"
      className={`activity-journal__event${isNew ? " is-new" : ""}`}
      onClick={() => onOpen(event)}
    >
      <span
        className={`activity-journal__icon activity-journal__icon--${event.icon}`}
        aria-hidden="true"
      >
        <EventGlyph icon={event.icon} />
      </span>
      <span className="activity-journal__thumb" aria-hidden="true">
        <GameThumbnail
          iconUrl={game?.iconUrl}
          coverArtUrl={game?.coverArtUrl}
          steamAppId={game?.steamAppId}
          name={gameName}
          className="activity-journal__thumb-img"
        />
      </span>
      <span className="activity-journal__content">
        <span className="activity-journal__title-row">
          <span className="activity-journal__event-title">{title}</span>
          {isNew && (
            <span className="activity-journal__new-badge">{newBadgeLabel}</span>
          )}
          <span className="activity-journal__time">{time}</span>
        </span>
        <span className="activity-journal__desc">{description}</span>
        <span className="activity-journal__event-game">{gameName}</span>
      </span>
    </button>
  );
});

export default ActivityJournalTab;
