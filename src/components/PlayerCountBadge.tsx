import {
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { ChevronRight, Eye } from "lucide-react";
import { useSteamPlayerCountInfo } from "../hooks/useSteamPlayerCount";
import PlayerCountModal from "./PlayerCountModal";
import { useLanguage } from "../context/LanguageContext";
import { formatCompactPlayerCount } from "../utils/playerCount";

/**
 * PlayerCountBadge
 * ────────────────
 * The player-count trigger for the Game hero, Store hero, Home spotlight,
 * Library rail and Activity sessions. All surfaces share this pill and the
 * same `PlayerCountModal`.
 *
 * Two readings
 * ────────────
 *  - Steam count available → "X playing", exactly as before.
 *  - No Steam count (Battle.net/Epic/standalone title, a launcher game with
 *    no appid, or Steam simply has no reading) → a compact "Community" pill
 *    that opens the same modal on its Community tab. It never shows a number:
 *    Twitch viewers and MMO Stats estimates are labelled as such there.
 *
 * A title alone is enough for the Community pill because both providers
 * resolve by name, so a game with no `igdbId` still gets its stats.
 *
 * Interaction
 * ───────────
 *  - Click, Enter or Space opens the floating modal (`aria-haspopup="dialog"`).
 *  - `interactive={false}` renders only a static Steam reading for Big
 *    Picture; community stats stay out of the controller flow.
 *  - The Steam count polls every 60s and refetches on focus via the shared
 *    store. While the first read is in flight nothing renders, so the pill
 *    never flickers between "Community" and a count.
 */

export interface PlayerCountBadgeProps {
  /** Steam appid. Absent for launcher-only games (Battle.net, Epic, …). */
  appId?: number;
  /**
   * IGDB id — resolves the exact Twitch category. Optional: without it the
   * providers fall back to the game title.
   */
  igdbId?: number;
  /** Extra className merged onto the root pill element for per-surface
   *  positioning (e.g. "hero-player-count" for absolute top-right). */
  className?: string;
  /** Local game title, shown immediately in the modal header. */
  gameName?: string;
  /** Static reading for Big Picture; defaults to the interactive modal. */
  interactive?: boolean;
}

export default function PlayerCountBadge({
  appId,
  igdbId,
  className = "",
  gameName,
  interactive = true,
}: PlayerCountBadgeProps) {
  const info = useSteamPlayerCountInfo(appId);
  const count = info.count;
  const { t, language } = useLanguage();
  const [open, setOpen] = useState(false);

  const title = gameName?.trim() ?? "";
  const hasSteamReading = appId != null && count != null && count > 0;
  // A community trigger needs a search term and must not flash while the
  // first Steam read is still in flight (`updatedAt` stays null until then).
  const canOfferCommunity =
    interactive &&
    (Boolean(title) || igdbId != null) &&
    (appId == null || info.updatedAt !== null);

  if (!hasSteamReading && !canOfferCommunity) return null;

  const toggle = (event?: ReactMouseEvent | ReactKeyboardEvent) => {
    event?.stopPropagation();
    setOpen((current) => !current);
  };

  const formatted = count != null ? count.toLocaleString(language) : "";
  const modal =
    interactive && open ? (
      <PlayerCountModal
        appId={appId}
        igdbId={igdbId}
        gameName={gameName}
        currentCount={count ?? 0}
        initialTab={hasSteamReading ? "overview" : "community"}
        onClose={() => setOpen(false)}
      />
    ) : null;

  if (!hasSteamReading) {
    return (
      <>
        <div
          className={[
            "steam-player-count",
            "steam-player-count--clickable",
            "steam-player-count--community",
            className,
          ]
            .filter(Boolean)
            .join(" ")}
          title={t("community.triggerTitle")}
          role="button"
          tabIndex={0}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t("community.triggerTitle")}
          onClick={toggle}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              toggle(event);
            }
          }}
        >
          <Eye size={13} aria-hidden="true" />
          <span className="steam-player-count-text">{t("community.trigger")}</span>
          <ChevronRight
            size={12}
            className="steam-player-count-chevron"
            aria-hidden="true"
          />
        </div>
        {modal}
      </>
    );
  }

  return (
    <>
      <div
        className={[
          "steam-player-count",
          interactive ? "steam-player-count--clickable" : "steam-player-count--static",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        title={
          interactive
            ? t("steamPlayer.badgeTitle", {
                count: formatted,
                breakdown: t("steamPlayer.onSteam", { count: formatted }),
              })
            : t("steamPlayer.staticBadgeTitle", { count: formatted })
        }
        role={interactive ? "button" : "img"}
        tabIndex={interactive ? 0 : undefined}
        aria-label={
          interactive
            ? t("steamPlayer.badgeAria", {
                count: formatted,
                breakdown: t("steamPlayer.onSteam", { count: formatted }),
              })
            : t("steamPlayer.staticBadgeTitle", { count: formatted })
        }
        aria-haspopup={interactive ? "dialog" : undefined}
        aria-expanded={interactive ? open : undefined}
        onClick={interactive ? toggle : undefined}
        onKeyDown={
          interactive
            ? (event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  toggle(event);
                }
              }
            : undefined
        }
        data-count={count}
      >
        <span className="steam-player-count-dot" aria-hidden="true" />
        <span
          className="steam-player-count-text"
          aria-live="polite"
          aria-atomic="true"
        >
          {formatCompactPlayerCount(count ?? 0)}
          <span className="steam-player-count-suffix">
            {" "}
            {t("steamPlayer.playingSuffix")}
          </span>
        </span>
        {interactive && (
          <ChevronRight
            size={12}
            className="steam-player-count-chevron"
            aria-hidden="true"
          />
        )}
      </div>

      {modal}
    </>
  );
}
