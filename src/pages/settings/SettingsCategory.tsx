import { useState, type ReactNode } from "react";
import { DocsHelpButton } from "../../components/docs/DocsHelp";
import { ChevronDownIcon } from "./settingsIcons";
import { useSettingsUi } from "./SettingsUiContext";

interface SettingsCategoryProps {
  /** Optional anchor id so a category can be deep-linked via `?section=`. */
  id?: string;
  icon?: ReactNode;
  title: ReactNode;
  desc?: ReactNode;
  /** Whether the category body is expanded. Categories start collapsed. */
  open: boolean;
  onToggle: () => void;
  /** Expert-only category: hidden while the Essentials filter is on. */
  advanced?: boolean;
  /** Screen-reader labels for the header toggle. */
  expandLabel?: string;
  collapseLabel?: string;
  /** Docs article id for the contextual "?" help button beside the header. */
  helpArticle?: string;
  /** Optional in-article heading slug for the help button's deep link. */
  helpHeading?: string;
  children: ReactNode;
}

/**
 * SettingsCategory — a collapsible grouping shell for the Integrations tab.
 *
 * The header (icon + title + description) is a full-width toggle; the body
 * collapses via the grid-template-rows 0fr → 1fr trick so the height eases
 * without JS measuring. The body mounts lazily on first open — deep links
 * auto-open their category and the section scroller polls for late-mounted
 * anchors — then stays mounted (marked `inert` while collapsed, so its
 * controls are neither focusable nor exposed to assistive tech) so anchors
 * remain in the DOM and in-progress edits survive a collapse/reopen.
 */
export default function SettingsCategory({
  id,
  icon,
  title,
  desc,
  open,
  onToggle,
  advanced,
  expandLabel,
  collapseLabel,
  helpArticle,
  helpHeading,
  children,
}: SettingsCategoryProps) {
  const { showAdvanced } = useSettingsUi();
  // Mount-on-first-open: collapsed-and-never-opened categories (the whole
  // Mods/Retro/Sync subtrees, every launcher tile, …) cost nothing until
  // the user actually expands them. Render-phase state adjustment so the
  // body mounts in the same commit that flips `open`, not a frame later.
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) setHasOpened(true);
  if (advanced && !showAdvanced) return null;

  return (
    <section className={`settings-category${open ? " is-open" : ""}`} id={id}>
      <div className="settings-category__head">
        <button
          type="button"
          className="settings-category__header"
          onClick={onToggle}
          aria-expanded={open}
          aria-label={open ? collapseLabel : expandLabel}
        >
          {icon && (
            <span className="settings-category__icon" aria-hidden>
              {icon}
            </span>
          )}
          <span className="settings-category__text">
            <span className="settings-category__title">{title}</span>
            {desc && <span className="settings-category__desc">{desc}</span>}
          </span>
          <span
            className={`settings-category__chevron${open ? " open" : ""}`}
            aria-hidden
          >
            <ChevronDownIcon />
          </span>
        </button>
        {helpArticle && (
          <span className="settings-category__help">
            <DocsHelpButton articleId={helpArticle} headingSlug={helpHeading} />
          </span>
        )}
      </div>
      <div className="settings-category__body">
        <div className="settings-category__content" inert={!open || undefined}>
          {hasOpened ? children : null}
        </div>
      </div>
    </section>
  );
}
