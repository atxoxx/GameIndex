import { useState, useMemo, useEffect } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button } from "../ui";
import type { Game } from "../../types/game";
import type { GameMod } from "../../types/mods";
import { buildModExport, workshopItemId, type ModExportFormat } from "./modExport";

interface ModExportModalProps {
  game: Game;
  mods: GameMod[];
  isOpen: boolean;
  onClose: () => void;
}

export default function ModExportModal({
  game,
  mods,
  isOpen,
  onClose,
}: ModExportModalProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [format, setFormat] = useState<ModExportFormat>("markdown");
  const [workshopTitles, setWorkshopTitles] = useState<Record<string, string>>({});
  const [resolvingTitles, setResolvingTitles] = useState(false);

  const workshopIds = useMemo(
    () => mods.map(workshopItemId).filter((id): id is string => !!id),
    [mods],
  );

  // Workshop rows only carry `Workshop #<id>` until Steam answers with the
  // public title. Best-effort: offline just keeps the placeholder ids.
  useEffect(() => {
    if (!isOpen || workshopIds.length === 0) {
      setResolvingTitles(false);
      return;
    }
    let cancelled = false;
    setResolvingTitles(true);
    invoke<Record<string, string>>("mods_workshop_titles", { ids: workshopIds })
      .then((titles) => {
        if (!cancelled) setWorkshopTitles(titles ?? {});
      })
      .catch(() => {
        if (!cancelled) setWorkshopTitles({});
      })
      .finally(() => {
        if (!cancelled) setResolvingTitles(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, workshopIds]);

  const exportedText = useMemo(
    () => buildModExport(game, mods, format, workshopTitles),
    [game, mods, format, workshopTitles],
  );

  if (!isOpen) return null;

  const handleCopy = () => {
    navigator.clipboard
      .writeText(exportedText)
      .then(() => showToast(t("mods.export.copied"), "success"))
      .catch(() => showToast(t("mods.copyFailed"), "error"));
  };

  return createPortal(
    <div className="mods-modal-backdrop" onClick={onClose}>
      <div
        className="mods-modal-card mods-modal-card--lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mods-export-title"
      >
        <div className="mods-modal-header">
          <div>
            <h3 id="mods-export-title">{t("mods.export.title")}</h3>
            <p className="mods-modal-subtitle">{t("mods.export.subtitle")}</p>
          </div>
          <Button variant="ghost" size="sm" iconOnly leftIcon={<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>}
            type="button"
            
            onClick={onClose}
            title={t("common.close")}
            aria-label={t("common.close")}
          ></Button>
        </div>

        {/* Format Selector Pills */}
        <div className="mods-export-format-row">
          <button
            type="button"
            className={`mods-filter-btn ${format === "markdown" ? "active" : ""}`}
            onClick={() => setFormat("markdown")}
          >
            {t("mods.export.markdown")}
          </button>
          <button
            type="button"
            className={`mods-filter-btn ${format === "text" ? "active" : ""}`}
            onClick={() => setFormat("text")}
          >
            {t("mods.export.text")}
          </button>
          {resolvingTitles ? (
            <span className="mods-export-hint" role="status">
              {t("mods.export.resolvingTitles")}
            </span>
          ) : null}
        </div>

        {/* Text Preview Box */}
        <pre className="mods-export-preview" tabIndex={0}>
          <code>{exportedText}</code>
        </pre>

        <div className="mods-modal-actions">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleCopy}
            disabled={resolvingTitles}
            leftIcon={
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            }
          >
            {t("mods.export.copy")}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
