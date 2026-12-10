import { useState } from "react";
import { Image as ImageIcon, ImageOff } from "lucide-react";
import { UrlListEditor } from "../../UrlListEditor";
import { SectionHeader } from "../EditFields";
import { useEditGame } from "../EditGameContext";

/** One screenshot preview: a lazy <img> with a broken-link marker on error,
 *  so dead URLs are visible in the editor instead of shipping silently. */
function ScreenshotPreview({ url }: { url: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return (
      <span className="edit-screenshot-preview edit-screenshot-preview--broken" title={url}>
        <ImageOff size={18} aria-hidden="true" />
        <span className="edit-screenshot-preview__url">{url}</span>
      </span>
    );
  }
  return (
    <span className="edit-screenshot-preview" title={url}>
      <img
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setBroken(true)}
      />
    </span>
  );
}

export function ScreenshotsSection() {
  const {
    t,
    editScreenshots,
    setEditScreenshots,
    fetchingImageKey,
    handleApplyIgdbImage,
    dirtyBySection,
    resetSection,
  } = useEditGame();

  return (
    <section className="edit-section" aria-labelledby="edit-section-screenshots">
      <SectionHeader
        id="edit-section-screenshots"
        title={t("edit.section.screenshots")}
        description={t("edit.section.screenshotsDesc")}
        changed={dirtyBySection.screenshots}
        onReset={() => resetSection("screenshots")}
      />

      {editScreenshots.length > 0 && (
        <div className="edit-screenshot-previews" aria-label={t("editExtras.screenshots")}>
          {editScreenshots.map((url) => (
            <ScreenshotPreview key={url} url={url} />
          ))}
        </div>
      )}

      <div id="edit-screenshots" className="edit-media-editor">
        <UrlListEditor
          title={t("editExtras.screenshots")}
          items={editScreenshots}
          onChange={setEditScreenshots}
          placeholder={t("edit.screenshots.placeholder")}
          emptyText={t("edit.screenshots.empty")}
          thumbnail={(url: string) => url}
          primaryActions={(url: string) => (
            <>
              <button
                type="button"
                className="lb-apply-btn"
                onClick={() => handleApplyIgdbImage(url, "cover")}
                disabled={fetchingImageKey !== null}
              >
                {t("edit.setAsCover")}
              </button>
              <button
                type="button"
                className="lb-apply-btn"
                onClick={() => handleApplyIgdbImage(url, "hero")}
                disabled={fetchingImageKey !== null}
              >
                {t("edit.setAsHero")}
              </button>
            </>
          )}
        />
      </div>

      <p className="edit-muted-note edit-media-note">
        <ImageIcon size={14} aria-hidden="true" />
        {t("edit.screenshots.hint")}
      </p>
    </section>
  );
}
