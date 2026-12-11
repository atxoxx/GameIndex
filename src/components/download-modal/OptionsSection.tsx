import { useLanguage } from "../../context/LanguageContext";
import type { PostAction, PostActionKind } from "../../types/download";
import { cacheStatusLabelKey } from "./statusLabels";
import type { CacheCheckStatus } from "./types";

/**
 * Modern Download Options section.
 * Renders interactive toggle cards with distinct icons, titles, and
 * descriptive helper subtitles.
 */
export function OptionsSection({
  autoExtract,
  onAutoExtract,
  chooseFiles,
  onChooseFiles,
  onSelectFiles,
  isFetchingFiles,
  isDirect,
  useDebrid,
  onUseDebrid,
  debridAvailable,
  cacheStatus,
  debridConfigured = false,
  showDebridSetup = false,
  onOpenDebridSettings,
  postActions = null,
  onPostActionsChange,
}: {
  autoExtract: boolean;
  onAutoExtract: (v: boolean) => void;
  chooseFiles: boolean;
  onChooseFiles: (v: boolean) => void;
  onSelectFiles: () => void;
  isFetchingFiles: boolean;
  isDirect: boolean;
  useDebrid: boolean;
  onUseDebrid: (v: boolean) => void;
  debridAvailable: boolean;
  cacheStatus: CacheCheckStatus;
  debridConfigured?: boolean;
  showDebridSetup?: boolean;
  onOpenDebridSettings?: () => void;
  postActions?: PostAction[] | null;
  onPostActionsChange?: (next: PostAction[] | null) => void;
}) {
  const { t } = useLanguage();
  // Debrid supports per-file selection too (the list is fetched from the
  // provider and the confirmed selection is filtered on the debrid side)
  // — only direct links, which are a single file, hide the option.
  const showChooseFiles = !isDirect;

  const cacheLabel = t(cacheStatusLabelKey(cacheStatus));

  const showDebridSetupCard = showDebridSetup && !debridConfigured;
  // null = inherit the global default (neither kind forced on).
  const inheritingPostActions = postActions === null;
  const currentPostActions: PostAction[] = postActions ?? [];
  const hasPostAction = (kind: PostActionKind) =>
    currentPostActions.some((a) => a.kind === kind);
  const togglePostAction = (kind: PostActionKind) => {
    if (!onPostActionsChange) return;
    // Empty result stays [] (explicit none), never null.
    const next = hasPostAction(kind)
      ? currentPostActions.filter((a) => a.kind !== kind)
      : [
          ...currentPostActions,
          {
            id: `pa_${Math.random().toString(36).slice(2, 10)}`,
            kind,
            onSuccess: true,
            onFailure: false,
            path: null,
          },
        ];
    onPostActionsChange(next);
  };

  return (
    <div className="dl-options-cards">
      {/* Auto-Extract Option */}
      <label className={`dl-option-card${autoExtract ? " is-active" : ""}`}>
        <div className="dl-option-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <polyline points="21 8 21 21 3 21 3 8" />
            <rect x="1" y="3" width="22" height="5" />
            <line x1="10" y1="12" x2="14" y2="12" />
          </svg>
        </div>
        <div className="dl-option-text">
          <span className="dl-option-heading">{t("downloadModal.autoExtract")}</span>
          <span className="dl-option-subtext">{t("downloadModal.autoExtractDesc")}</span>
        </div>
        <span className="dl-switch-toggle">
          <input
            type="checkbox"
            checked={autoExtract}
            onChange={(e) => onAutoExtract(e.target.checked)}
          />
          <span className="dl-switch-slider" aria-hidden />
        </span>
      </label>

      {/* Debrid setup prompt (replaces the toggle until a provider is configured) */}
      {showDebridSetupCard && (
        <div className="dl-option-card dl-option-card--debrid dl-option-card--setup">
          <div className="dl-option-icon dl-option-icon--debrid">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </div>
          <div className="dl-option-text">
            <span className="dl-option-heading">{t("downloadModal.debridSetupTitle")}</span>
            <span className="dl-option-subtext">{t("downloadModal.debridSetupDesc")}</span>
          </div>
          <button
            type="button"
            className="dl-debrid-setup-btn"
            onClick={() => onOpenDebridSettings?.()}
            disabled={!onOpenDebridSettings}
          >
            {t("downloadModal.debridSetupButton")}
          </button>
        </div>
      )}

      {/* Debrid Option */}
      {debridAvailable && !showDebridSetupCard && (
        <label className={`dl-option-card dl-option-card--debrid${useDebrid ? " is-active" : ""}`}>
          <div className="dl-option-icon dl-option-icon--debrid">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </div>
          <div className="dl-option-text">
            <div className="dl-option-title-row">
              <span className="dl-option-heading">{t("downloadModal.useDebrid")}</span>
              {cacheStatus !== "idle" && (
                <span
                  className={`dl-cache-badge dl-cache-badge--${cacheStatus}`}
                  title={cacheLabel}
                >
                  {cacheStatus === "checking" && <span className="dl-cache-spinner" aria-hidden />}
                  {cacheStatus === "cached" && "⚡ "}
                  <span className="dl-cache-badge-text">{cacheLabel}</span>
                </span>
              )}
            </div>
            <span className="dl-option-subtext">{t("downloadModal.useDebridDesc")}</span>
          </div>
          <span className="dl-switch-toggle">
            <input
              type="checkbox"
              checked={useDebrid}
              onChange={(e) => onUseDebrid(e.target.checked)}
            />
            <span className="dl-switch-slider" aria-hidden />
          </span>
        </label>
      )}

      {/* Choose Files Option */}
      {showChooseFiles && (
        <div className={`dl-option-card dl-option-card--files${chooseFiles ? " is-active" : ""}`}>
          <label className="dl-option-row">
            <div className="dl-option-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="16" y1="13" x2="8" y2="13" />
                <line x1="16" y1="17" x2="8" y2="17" />
                <polyline points="10 9 9 9 8 9" />
              </svg>
            </div>
            <div className="dl-option-text">
              <span className="dl-option-heading">{t("downloadModal.chooseFiles")}</span>
              <span className="dl-option-subtext">{t("downloadModal.chooseFilesDesc")}</span>
            </div>
            <span className="dl-switch-toggle">
              <input
                type="checkbox"
                checked={chooseFiles}
                onChange={(e) => onChooseFiles(e.target.checked)}
              />
              <span className="dl-switch-slider" aria-hidden />
            </span>
          </label>
          {chooseFiles && (
            <button
              type="button"
              className="dl-file-select-cta"
              onClick={onSelectFiles}
              disabled={isFetchingFiles}
            >
              {isFetchingFiles ? (
                <span className="dl-file-select-spinner" aria-hidden />
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <polyline points="8 17 12 21 16 17" />
                  <line x1="12" y1="12" x2="12" y2="21" />
                  <path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.29" />
                </svg>
              )}
              <span>
                {isFetchingFiles
                  ? t("downloadModal.fetchingFileList")
                  : t("downloadModal.selectFiles")}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Post-download actions */}
      {onPostActionsChange && (
        <div className="dl-post-actions-row">
          {(["openFolder", "launchInstaller"] as const).map((kind) => {
            const active = hasPostAction(kind);
            return (
              <button
                key={kind}
                type="button"
                className={`dl-post-action-chip${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => togglePostAction(kind)}
              >
                {kind === "openFolder"
                  ? t("settings.downloads.postAction.openFolder")
                  : t("settings.downloads.postAction.launchInstaller")}
              </button>
            );
          })}
          {inheritingPostActions && (
            <span className="dl-post-actions-hint">
              {t("addDownloadModal.postActionsInherit")}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
