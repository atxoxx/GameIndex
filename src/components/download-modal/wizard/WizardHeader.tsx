import { useState } from "react";
import { Check, Download, X } from "lucide-react";
import { useLanguage } from "../../../context/LanguageContext";
import type { WizardStep } from "./wizardModel";
import type { WizardSearchProgress } from "./useWizardSearch";

const STEPS: WizardStep[] = ["site", "release", "download"];

function stepLabelKey(step: WizardStep): string {
  if (step === "site") return "downloadModal.wizardStepSite";
  if (step === "release") return "downloadModal.wizardStepRelease";
  return "downloadModal.wizardStepDownload";
}

export function WizardHeader({
  gameName,
  gameCover,
  step,
  searching,
  progress,
  resultCount,
  sourceCount,
  expert,
  canGoRelease,
  canGoDownload,
  onStepSelect,
  onToggleExpert,
  onClose,
}: {
  gameName: string;
  gameCover?: string | null;
  step: WizardStep;
  searching: boolean;
  progress: WizardSearchProgress | null;
  resultCount: number;
  sourceCount: number;
  expert: boolean;
  canGoRelease: boolean;
  canGoDownload: boolean;
  onStepSelect: (step: WizardStep) => void;
  onToggleExpert: (expert: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const showCover = Boolean(gameCover) && failedCover !== gameCover;
  const stepIndex = STEPS.indexOf(step);

  const siteCount = sourceCount || progress?.total || 0;
  const statusText = searching
    ? progress && progress.total > 1
      ? t("downloadModal.searchingSources", {
          completed: progress.completed,
          total: progress.total,
        })
      : siteCount > 0
        ? t("downloadModal.wizardSearchingSites", { count: siteCount })
        : `${t("downloadModal.stepSearching")}…`
    : t("downloadModal.wizardStatusReady", {
        sites: sourceCount,
        releases: resultCount,
      });

  return (
    <div className="dlw-header">
      <div className="dlw-header-main">
        {showCover ? (
          <img
            src={gameCover ?? ""}
            alt=""
            className="dlw-cover"
            draggable={false}
            onError={() => setFailedCover(gameCover ?? null)}
          />
        ) : (
          <div className="dlw-cover dlw-cover--fallback" aria-hidden>
            <Download size={20} />
          </div>
        )}
        <div className="dlw-header-copy">
          <span className="dlw-eyebrow">{t("downloadButton.download")}</span>
          <h2 className="dlw-title" title={gameName}>
            {gameName}
          </h2>
          <p className="dlw-subtitle" aria-live="polite">
            {statusText}
          </p>
        </div>
        <div className="dlw-header-actions">
          <div
            className="dlw-mode-switch"
            role="radiogroup"
            aria-label={t("downloadModal.wizardExpertToggle")}
          >
            <button
              type="button"
              role="radio"
              aria-checked={!expert}
              className={`dlw-mode-btn${!expert ? " is-active" : ""}`}
              onClick={() => onToggleExpert(false)}
            >
              {t("downloadModal.wizardSimple")}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={expert}
              className={`dlw-mode-btn${expert ? " is-active" : ""}`}
              onClick={() => onToggleExpert(true)}
            >
              {t("downloadModal.wizardExpert")}
            </button>
          </div>
          <button
            type="button"
            className="dlw-close"
            onClick={onClose}
            aria-label={t("common.close")}
            title={`${t("common.close")} (Esc)`}
          >
            <X size={18} aria-hidden />
          </button>
        </div>
      </div>

      <ol className="dlw-steps" aria-label={t("downloadModal.wizardStepsAria")}>
        {STEPS.map((candidate, index) => {
          const active = candidate === step;
          const complete = index < stepIndex;
          const reachable =
            index === 0 ||
            (candidate === "release" && canGoRelease) ||
            (candidate === "download" && canGoDownload);
          return (
            <li key={candidate} className="dlw-step-item">
              <button
                type="button"
                className={`dlw-step${active ? " is-active" : ""}${complete ? " is-complete" : ""}`}
                disabled={!reachable || active}
                aria-current={active ? "step" : undefined}
                onClick={() => reachable && !active && onStepSelect(candidate)}
              >
                <span className="dlw-step-index" aria-hidden>
                  {complete ? <Check size={14} /> : index + 1}
                </span>
                <span className="dlw-step-label">{t(stepLabelKey(candidate))}</span>
              </button>
              {index < STEPS.length - 1 && <span className="dlw-step-sep" aria-hidden />}
            </li>
          );
        })}
      </ol>

      {searching && progress && progress.total > 1 && (
        <div
          className="dlw-progress-line"
          role="progressbar"
          aria-valuenow={progress.completed}
          aria-valuemin={0}
          aria-valuemax={progress.total}
        >
          <div
            className="dlw-progress-fill"
            style={{
              width: `${Math.max(4, Math.min(100, (progress.completed / progress.total) * 100))}%`,
            }}
          />
        </div>
      )}
    </div>
  );
}
