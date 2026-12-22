import { useEffect, useRef, useState } from "react";
import {
  Check,
  Edit3,
  FileText,
  ImagePlus,
  Smile,
  Star,
  Tag,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useSessionNotes } from "../../context/SessionNotesContext";
import { Button } from "../ui";
import {
  MAX_COMPANIONS_LENGTH,
  MAX_SESSION_NOTE_LENGTH,
  MAX_SESSION_SCREENSHOTS,
  SESSION_MOODS,
  downscaleScreenshotFile,
  type SessionMood,
} from "../../utils/activity/sessionMeta";
import "./activity-extras.css";

interface ActivitySessionNotesProps {
  sessionId: string;
  /** Extra action rendered beside the title. */
  action?: React.ReactNode;
}

const RATING_VALUES = [1, 2, 3, 4, 5] as const;

/**
 * The session note editor used by the inspector drawer. Notes and tags are
 * owned by SessionNotesContext, so the same content appears wherever a
 * session is shown. Rating, mood, companions and small screenshot thumbnails
 * are optional enrichments stored in the same record.
 */
export function ActivitySessionNotes({ sessionId, action }: ActivitySessionNotesProps) {
  const { t } = useLanguage();
  const {
    getNote,
    setNote,
    setTags,
    setRating,
    setMood,
    setCompanions,
    addScreenshot,
    removeScreenshot,
  } = useSessionNotes();
  const noteData = getNote(sessionId);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(noteData.note);
  const [tags, setTagsDraft] = useState(noteData.tags);
  const [tagInput, setTagInput] = useState("");
  const [ratingDraft, setRatingDraft] = useState<number | undefined>(noteData.rating);
  const [moodDraft, setMoodDraft] = useState<SessionMood | undefined>(noteData.mood);
  const [companionsDraft, setCompanionsDraft] = useState(noteData.companions ?? "");
  const [screenshotsDraft, setScreenshotsDraft] = useState<string[]>(noteData.screenshots ?? []);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const [processingShot, setProcessingShot] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const screenshotsDraftRef = useRef<string[]>(noteData.screenshots ?? []);
  const activeShotJobRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeShotJobRef.current?.abort();
      activeShotJobRef.current = null;
    };
  }, []);

  const replaceScreenshotsDraft = (next: string[]) => {
    screenshotsDraftRef.current = next;
    setScreenshotsDraft(next);
  };

  const abortScreenshotJob = () => {
    activeShotJobRef.current?.abort();
    activeShotJobRef.current = null;
    setProcessingShot(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  // Switching to another session while the editor is open should show that
  // session's note, not carry the previous draft across.
  useEffect(() => {
    activeShotJobRef.current?.abort();
    activeShotJobRef.current = null;
    const fresh = getNote(sessionId);
    setEditing(false);
    setDraft(fresh.note);
    setTagsDraft(fresh.tags);
    setTagInput("");
    setRatingDraft(fresh.rating);
    setMoodDraft(fresh.mood);
    setCompanionsDraft(fresh.companions ?? "");
    screenshotsDraftRef.current = fresh.screenshots ?? [];
    setScreenshotsDraft(screenshotsDraftRef.current);
    setScreenshotError(null);
    setProcessingShot(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  const beginEditing = () => {
    abortScreenshotJob();
    setDraft(noteData.note);
    setTagsDraft(noteData.tags);
    setTagInput("");
    setRatingDraft(noteData.rating);
    setMoodDraft(noteData.mood);
    setCompanionsDraft(noteData.companions ?? "");
    screenshotsDraftRef.current = noteData.screenshots ?? [];
    setScreenshotsDraft(screenshotsDraftRef.current);
    setScreenshotError(null);
    setEditing(true);
  };

  const cancelEditing = () => {
    abortScreenshotJob();
    setEditing(false);
    setDraft(noteData.note);
    setTagsDraft(noteData.tags);
    setRatingDraft(noteData.rating);
    setMoodDraft(noteData.mood);
    setCompanionsDraft(noteData.companions ?? "");
    screenshotsDraftRef.current = noteData.screenshots ?? [];
    setScreenshotsDraft(screenshotsDraftRef.current);
    setScreenshotError(null);
  };

  const commit = () => {
    setNote(sessionId, draft);
    setTags(sessionId, tags);
    setRating(sessionId, ratingDraft);
    setMood(sessionId, moodDraft);
    setCompanions(sessionId, companionsDraft);
    const latestShots = screenshotsDraftRef.current;
    const existing = noteData.screenshots ?? [];
    for (let index = existing.length - 1; index >= 0; index -= 1) {
      if (!latestShots.includes(existing[index])) {
        removeScreenshot(sessionId, index);
      }
    }
    for (const shot of latestShots) {
      if (!existing.includes(shot)) addScreenshot(sessionId, shot);
    }
    setEditing(false);
  };

  const addTag = () => {
    const clean = tagInput.trim();
    if (!clean || tags.some((tag) => tag.toLowerCase() === clean.toLowerCase())) return;
    const next = [...tags, clean];
    setTagsDraft(next);
    setTags(sessionId, next);
    setTagInput("");
  };

  const removeTag = (tag: string) => {
    const next = tags.filter((entry) => entry !== tag);
    setTagsDraft(next);
    setTags(sessionId, next);
  };

  const handleScreenshotFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    activeShotJobRef.current?.abort();
    const controller = new AbortController();
    activeShotJobRef.current = controller;
    setScreenshotError(null);
    setProcessingShot(true);
    try {
      for (const file of Array.from(files)) {
        if (controller.signal.aborted || !mountedRef.current) return;
        if (screenshotsDraftRef.current.length >= MAX_SESSION_SCREENSHOTS) {
          setScreenshotError(t("sessionNotes.screenshotsLimit", { max: MAX_SESSION_SCREENSHOTS }));
          break;
        }
        const dataUrl = await downscaleScreenshotFile(file, controller.signal);
        if (controller.signal.aborted || !mountedRef.current) return;
        if (!dataUrl) {
          setScreenshotError(t("sessionNotes.screenshotFailed"));
          continue;
        }
        const latest = screenshotsDraftRef.current;
        if (latest.includes(dataUrl)) continue;
        if (latest.length >= MAX_SESSION_SCREENSHOTS) {
          setScreenshotError(t("sessionNotes.screenshotsLimit", { max: MAX_SESSION_SCREENSHOTS }));
          break;
        }
        replaceScreenshotsDraft([...latest, dataUrl]);
      }
    } finally {
      if (activeShotJobRef.current === controller) activeShotJobRef.current = null;
      if (mountedRef.current && !controller.signal.aborted) {
        setProcessingShot(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    }
  };

  const removeDraftScreenshot = (index: number) => {
    const next = screenshotsDraftRef.current.filter((_, i) => i !== index);
    replaceScreenshotsDraft(next);
  };

  const hasExtras = Boolean(
    noteData.rating ||
      noteData.mood ||
      noteData.companions ||
      (noteData.screenshots && noteData.screenshots.length > 0),
  );

  return (
    <section className="activity-note">
      <header className="activity-note__head">
        <h3 className="activity-note__title">
          <FileText size={14} aria-hidden="true" />
          {t("sessionNotes.title")}
        </h3>
        <div className="activity-note__actions">
          {action}
          {!editing && (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Edit3 size={13} />}
              onClick={beginEditing}
            >
              {noteData.note || hasExtras ? t("common.edit") : t("sessionNotes.addNote")}
            </Button>
          )}
        </div>
      </header>

      {editing ? (
        <div className="activity-note__editor">
          <textarea
            className="activity-note__textarea"
            rows={4}
            value={draft}
            maxLength={MAX_SESSION_NOTE_LENGTH}
            placeholder={t("sessionNotes.placeholder")}
            aria-label={t("sessionNotes.title")}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="activity-note__tag-row">
            <input
              type="text"
              className="activity-note__tag-input"
              value={tagInput}
              maxLength={32}
              placeholder={t("sessionNotes.tagPlaceholder")}
              aria-label={t("sessionNotes.tagPlaceholder")}
              onChange={(event) => setTagInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addTag();
                }
              }}
            />
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Tag size={12} />}
              onClick={addTag}
              disabled={!tagInput.trim()}
            >
              {t("sessionNotes.addTag")}
            </Button>
          </div>
          {tags.length > 0 && (
            <div className="activity-note__tags">
              {tags.map((tag) => (
                <span key={tag} className="activity-note__tag">
                  {tag}
                  <button
                    type="button"
                    className="activity-note__tag-remove"
                    aria-label={`${t("common.delete")} ${tag}`}
                    onClick={() => removeTag(tag)}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="activity-note__extras">
            <div className="activity-note__field">
              <span className="activity-note__field-label" id={`session-rating-${sessionId}`}>
                <Star size={12} aria-hidden="true" />
                {t("sessionNotes.rating")}
              </span>
              <div
                className="activity-note__stars"
                role="group"
                aria-labelledby={`session-rating-${sessionId}`}
              >
                {RATING_VALUES.map((value) => {
                  const active = (ratingDraft ?? 0) >= value;
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`activity-note__star${active ? " is-active" : ""}`}
                      aria-pressed={(ratingDraft ?? 0) === value}
                      aria-label={t("sessionNotes.ratingStar", { n: value })}
                      title={t("sessionNotes.ratingStar", { n: value })}
                      onClick={() =>
                        setRatingDraft((previous) => (previous === value ? undefined : value))
                      }
                    >
                      <Star size={16} fill={active ? "currentColor" : "none"} aria-hidden="true" />
                    </button>
                  );
                })}
                {ratingDraft !== undefined && (
                  <button
                    type="button"
                    className="activity-note__link-btn"
                    onClick={() => setRatingDraft(undefined)}
                  >
                    {t("sessionNotes.clearRating")}
                  </button>
                )}
              </div>
            </div>

            <div className="activity-note__field">
              <span className="activity-note__field-label" id={`session-mood-${sessionId}`}>
                <Smile size={12} aria-hidden="true" />
                {t("sessionNotes.mood")}
              </span>
              <div
                className="activity-note__moods"
                role="group"
                aria-labelledby={`session-mood-${sessionId}`}
              >
                {SESSION_MOODS.map((mood) => (
                  <button
                    key={mood}
                    type="button"
                    className={`activity-note__mood${moodDraft === mood ? " is-active" : ""}`}
                    aria-pressed={moodDraft === mood}
                    onClick={() =>
                      setMoodDraft((previous) => (previous === mood ? undefined : mood))
                    }
                  >
                    {t(`sessionNotes.mood.${mood}`)}
                  </button>
                ))}
              </div>
            </div>

            <label className="activity-note__field">
              <span className="activity-note__field-label">
                <Users size={12} aria-hidden="true" />
                {t("sessionNotes.companions")}
              </span>
              <input
                type="text"
                className="activity-note__input"
                value={companionsDraft}
                maxLength={MAX_COMPANIONS_LENGTH}
                placeholder={t("sessionNotes.companionsPlaceholder")}
                onChange={(event) => setCompanionsDraft(event.target.value)}
              />
            </label>

            <div className="activity-note__field">
              <span className="activity-note__field-label">
                <ImagePlus size={12} aria-hidden="true" />
                {t("sessionNotes.screenshots")}
              </span>
              {screenshotsDraft.length > 0 && (
                <div className="activity-note__shots">
                  {screenshotsDraft.map((shot, index) => (
                    <span key={`${index}-${shot.slice(-24)}`} className="activity-note__shot">
                      <img src={shot} alt={t("sessionNotes.screenshotAlt", { n: index + 1 })} />
                      <button
                        type="button"
                        className="activity-note__shot-remove"
                        aria-label={t("sessionNotes.removeScreenshot", { n: index + 1 })}
                        onClick={() => removeDraftScreenshot(index)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="activity-note__shot-add">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  multiple
                  className="activity-note__file"
                  disabled={
                    processingShot || screenshotsDraft.length >= MAX_SESSION_SCREENSHOTS
                  }
                  aria-label={t("sessionNotes.addScreenshot")}
                  onChange={(event) => void handleScreenshotFiles(event.target.files)}
                />
                <span className="activity-note__hint">
                  {t("sessionNotes.screenshotsHint", {
                    max: MAX_SESSION_SCREENSHOTS,
                  })}
                </span>
              </div>
              {screenshotError && (
                <span className="activity-note__error" role="alert">
                  {screenshotError}
                </span>
              )}
            </div>
          </div>

          <div className="activity-note__editor-actions">
            <Button variant="ghost" size="sm" onClick={cancelEditing}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Check size={13} />}
              onClick={commit}
            >
              {t("common.save")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="activity-note__body">
          {noteData.note ? (
            <p className="activity-note__text">{noteData.note}</p>
          ) : (
            <p className="activity-note__empty">{t("sessionNotes.noNotes")}</p>
          )}
          {noteData.tags.length > 0 && (
            <div className="activity-note__tags">
              {noteData.tags.map((tag) => (
                <span key={tag} className="activity-note__tag">
                  {tag}
                </span>
              ))}
            </div>
          )}
          {hasExtras && (
            <div className="activity-note__summary">
              {noteData.rating !== undefined && (
                <span
                  className="activity-note__summary-stars"
                  role="img"
                  aria-label={t("sessionNotes.ratingValue", { rating: noteData.rating })}
                >
                  {RATING_VALUES.map((value) => (
                    <Star
                      key={value}
                      size={13}
                      fill={value <= (noteData.rating ?? 0) ? "currentColor" : "none"}
                      className={value <= (noteData.rating ?? 0) ? "is-active" : ""}
                      aria-hidden="true"
                    />
                  ))}
                </span>
              )}
              {noteData.mood && (
                <span className="activity-note__summary-chip">
                  {t(`sessionNotes.mood.${noteData.mood}`)}
                </span>
              )}
              {noteData.companions && (
                <span className="activity-note__summary-chip">
                  <Users size={11} aria-hidden="true" />
                  {noteData.companions}
                </span>
              )}
            </div>
          )}
          {noteData.screenshots && noteData.screenshots.length > 0 && (
            <div className="activity-note__shots">
              {noteData.screenshots.map((shot, index) => (
                <span key={`${index}-${shot.slice(-24)}`} className="activity-note__shot">
                  <img src={shot} alt={t("sessionNotes.screenshotAlt", { n: index + 1 })} />
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
