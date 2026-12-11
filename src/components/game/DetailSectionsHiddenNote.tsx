import { memo, useMemo } from "react";
import { Link } from "react-router-dom";
import type { DetailSectionKey } from "../../context/SettingsContext";
import { useLayoutSettings, useSettings } from "../../context/SettingsContext";
import { useLanguage } from "../../context/LanguageContext";
import { isDetailSectionKeyAvailable } from "../../context/interfaceLayout";
import { IconExternalLink } from "./icons";

/**
 * DetailSectionsHiddenNote
 *
 *  When the user hides one or more detail sections (Settings → Appearance →
 *  Game & Store Detail Sections), this card appears at the top of the page's
 *  Overview tab to explain why content is missing and point back to where it
 *  can be restored. Renders nothing when every applicable section is visible.
 *
 *  `sections` lists the sections this page actually renders, so the card on
 *  the store page never mentions library-only tabs (Mods, News, Activity).
 */

interface DetailSectionsHiddenNoteProps {
  /** Sections rendered by this page, in display order. */
  sections: DetailSectionKey[];
}

function DetailSectionsHiddenNote({ sections }: DetailSectionsHiddenNoteProps) {
  const { t } = useLanguage();
  const { detailSectionVisible } = useLayoutSettings();
  const { showDeckVerified } = useSettings();

  // Only name sections the host can actually render: a Deck-only section the
  // user hid while Deck UI was on must not be listed once the level is lowered.
  const hidden = useMemo(
    () =>
      sections.filter(
        (key) =>
          !detailSectionVisible[key] &&
          isDetailSectionKeyAvailable(key, { showDeckVerified }),
      ),
    [sections, detailSectionVisible, showDeckVerified],
  );
  if (hidden.length === 0) return null;

  return (
    <section className="game-section detail-sections-note">
      <h2 className="detail-sections-note__title">
        {t("settings.detailSections.hiddenNoteTitle")}
      </h2>
      <p className="detail-sections-note__intro">
        {t("settings.detailSections.hiddenNoteIntro")}
      </p>
      <ul className="detail-sections-note__list">
        {hidden.map((key) => (
          <li key={key}>{t(`settings.detailSections.${key}.title`)}</li>
        ))}
      </ul>
      <p className="detail-sections-note__manage">
        {t("settings.detailSections.hiddenNoteManage")}
      </p>
      <Link
        to="/settings/interface?section=interface-studio"
        className="ui-btn ui-btn--ghost ui-btn--sm detail-sections-note__settings"
      >
        <IconExternalLink size={13} />
        <span>Open in Settings</span>
      </Link>
    </section>
  );
}

export default memo(DetailSectionsHiddenNote);