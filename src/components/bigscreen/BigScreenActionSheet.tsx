// BigScreenActionSheet — the handheld preset's game action sheet.
//
// A long press on a game card (see `useLongPress`) opens this bottom
// sheet. Every row is a native <button> registered with the same focus
// engine the controller uses (`useFocusable`), so D-pad + A and touch
// reach the same actions with the same focus ring.
//
// Back behaviour follows the other Big Screen modals: the root carries
// `data-bigscreen-overlay`, the gamepad engine turns B/X into a synthetic
// Escape while it is mounted, and the Escape listener below closes the
// sheet.
//
// Layout is owned by the handheld stylesheet against this class
// contract:
//   .bs-actionsheet
//   .bs-actionsheet__backdrop
//   .bs-actionsheet__sheet
//   .bs-actionsheet__handle
//   .bs-actionsheet__title
//   .bs-actionsheet__list
//   .bs-actionsheet__item
//   .bs-actionsheet__item-icon
//   .bs-actionsheet__cancel

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Game } from "../../types/game";
import { useFocusable } from "../../hooks/useFocusable";
import { useLanguage } from "../../context/LanguageContext";

export interface BigScreenActionSheetProps {
  /** The game the sheet acts on. `null` renders nothing. */
  game: Game | null;
  /** Shows the running indicator on the Play row. */
  isRunning: boolean;
  /** Called on Cancel, Escape, backdrop click, or after an action runs. */
  onClose: () => void;
  onPlay: (game: Game) => void;
  onInstall: (game: Game) => void;
  onDetails: (game: Game) => void;
  onToggleFavorite: (game: Game) => void;
}

interface SheetActionProps {
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  className?: string;
  running?: boolean;
}

/**
 * One sheet row. A separate component so the conditional Play/Install
 * rows each own a `useFocusable` call without changing the sheet's hook
 * order when the game is swapped.
 */
function SheetAction({ label, icon, onSelect, className, running }: SheetActionProps) {
  const focusable = useFocusable(onSelect);
  return (
    <button
      type="button"
      className={`bs-actionsheet__item${className ? ` ${className}` : ""}`}
      data-running={running ? "true" : undefined}
      {...focusable}
    >
      <span className="bs-actionsheet__item-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="bs-actionsheet__item-label">{label}</span>
    </button>
  );
}

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const PLAY_ICON = (
  <Icon>
    <path d="m8 5 11 7-11 7V5Z" fill="currentColor" stroke="none" />
  </Icon>
);

const INSTALL_ICON = (
  <Icon>
    <path d="M12 3v12" />
    <path d="m7 10 5 5 5-5" />
    <path d="M5 21h14" />
  </Icon>
);

const DETAILS_ICON = (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v6" />
    <path d="M12 7h.01" />
  </Icon>
);

const HEART_ICON = (
  <Icon>
    <path d="M20.8 8.8c0 5.4-8.8 10.2-8.8 10.2S3.2 14.2 3.2 8.8A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 8.8 2.8Z" />
  </Icon>
);

const HEART_FILLED_ICON = (
  <Icon>
    <path
      d="M20.8 8.8c0 5.4-8.8 10.2-8.8 10.2S3.2 14.2 3.2 8.8A4.8 4.8 0 0 1 12 6a4.8 4.8 0 0 1 8.8 2.8Z"
      fill="currentColor"
    />
  </Icon>
);

const CANCEL_ICON = (
  <Icon>
    <path d="M6 6l12 12" />
    <path d="M18 6 6 18" />
  </Icon>
);

export default function BigScreenActionSheet({
  game,
  isRunning,
  onClose,
  onPlay,
  onInstall,
  onDetails,
  onToggleFavorite,
}: BigScreenActionSheetProps) {
  const { t } = useLanguage();
  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const gameId = game?.id ?? null;

  // Focus the first row on open so the controller and touch share an
  // entry point, and so Escape/Back has an obvious counterpart.
  useEffect(() => {
    if (!gameId) return;
    const first = sheetRef.current?.querySelector<HTMLButtonElement>(
      ".bs-actionsheet__item",
    );
    first?.focus({ preventScroll: true });
  }, [gameId]);

  // Escape closes; the gamepad engine dispatches a synthetic Escape for
  // B/X while `data-bigscreen-overlay` is mounted (same as BigScreenModal).
  useEffect(() => {
    if (!gameId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [gameId, onClose]);

  if (!game) return null;

  // Selecting an action dismisses the sheet before the caller navigates
  // or opens another surface.
  const run = (action: () => void) => {
    action();
    onClose();
  };

  const hasInstallState = typeof game.installed === "boolean";
  const installed = game.installed === true;
  const showPlay = !hasInstallState || installed;
  const favorite = game.favorite === true;

  return createPortal(
    <div className="bs-actionsheet" data-bigscreen-overlay="true">
      <div
        className="bs-actionsheet__backdrop"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        className="bs-actionsheet__sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-game-id={game.id}
      >
        <div className="bs-actionsheet__handle" aria-hidden="true" />
        <h2 className="bs-actionsheet__title" id={titleId}>
          {t("bigscreen.actionsheet.title")}
        </h2>

        <div className="bs-actionsheet__list">
          {showPlay ? (
            <SheetAction
              label={t("bigscreen.actionsheet.play")}
              icon={PLAY_ICON}
              running={isRunning}
              onSelect={() => run(() => onPlay(game))}
            />
          ) : null}

          {hasInstallState && !installed ? (
            <SheetAction
              label={t("bigscreen.actionsheet.install")}
              icon={INSTALL_ICON}
              onSelect={() => run(() => onInstall(game))}
            />
          ) : null}

          <SheetAction
            label={t("bigscreen.actionsheet.details")}
            icon={DETAILS_ICON}
            onSelect={() => run(() => onDetails(game))}
          />

          <SheetAction
            label={t(
              favorite
                ? "bigscreen.actionsheet.unfavorite"
                : "bigscreen.actionsheet.favorite",
            )}
            icon={favorite ? HEART_FILLED_ICON : HEART_ICON}
            onSelect={() => run(() => onToggleFavorite(game))}
          />
        </div>

        <SheetAction
          label={t("bigscreen.actionsheet.cancel")}
          icon={CANCEL_ICON}
          className="bs-actionsheet__cancel"
          onSelect={onClose}
        />
      </div>
    </div>,
    document.body,
  );
}
