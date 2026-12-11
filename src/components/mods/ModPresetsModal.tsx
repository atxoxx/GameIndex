import { memo, useMemo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import { Button } from "../ui";
import type { Game } from "../../types/game";
import type { GameMod, ModProfile } from "../../types/mods";
import type { useMo2 } from "../../hooks/useMo2";
import { formatDate } from "../../utils/localeFormat";
import { ModPresetExportModal } from "./ModPresetExportModal";

export interface ModPreset {
  id: string;
  name: string;
  createdAt: number;
  gameId: string;
  modStates: Record<string, boolean>;
  order?: string[];
}

interface ModPresetsModalProps {
  game: Game;
  mods: GameMod[];
  isOpen: boolean;
  onClose: () => void;
  onApplyPreset: (preset: ModPreset) => Promise<void>;
  mo2?: ReturnType<typeof useMo2>;
}

export function getGamePresets(gameId: string): ModPreset[] {
  try {
    const raw = localStorage.getItem(`gamelib_mods_presets_${gameId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveGamePresets(gameId: string, presets: ModPreset[]) {
  try {
    localStorage.setItem(`gamelib_mods_presets_${gameId}`, JSON.stringify(presets));
  } catch {
    // ignore
  }
}

function ModPresetsModal({
  game,
  mods,
  isOpen,
  onClose,
  onApplyPreset,
  mo2,
}: ModPresetsModalProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const [presets, setPresets] = useState<ModPreset[]>([]);
  const [nameInput, setNameInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [exportPreset, setExportPreset] = useState<ModPreset | null>(null);

  const hasMo2 = !!(mo2 && mo2.instances.length > 0 && mo2.selectedInstance);
  const [activeTab, setActiveTab] = useState<"mo2" | "standard">("standard");

  // MO2 Profile Creation state
  const [mo2NewName, setMo2NewName] = useState("");
  const [mo2CloneFrom, setMo2CloneFrom] = useState<string>("");
  const [mo2Busy, setMo2Busy] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setNameInput("");
      setMo2NewName("");
      if (hasMo2) {
        setActiveTab("mo2");
        setMo2CloneFrom(mo2?.selectedProfile || "");
      } else {
        setActiveTab("standard");
      }
      // Backend rows carry `loadOrder` (ModProfileRow), not the modal's
      // `order` — mapping p.order dropped the saved order of every
      // DB-backed preset, so applying one never restored load order.
      invoke<ModProfile[]>("mods_profiles_list", { gameId: game.id })
        .then((rows) => setPresets(rows.map((p) => ({
          id: p.id,
          name: p.name,
          // Same seconds→ms normalisation the Profiles tab applies, so
          // legacy rows don't render as 1970 dates here.
          createdAt: p.createdAt < 1e12 ? p.createdAt * 1000 : p.createdAt,
          gameId: p.gameId,
          modStates: (p.modStates ?? {}) as Record<string, boolean>,
          order: p.loadOrder,
        }))))
        .catch(() => setPresets(getGamePresets(game.id)));
    }
  }, [isOpen, game.id, hasMo2, mo2?.selectedProfile]);

  // Enabled/total counts per preset, computed once per list change instead
  // of scanning every modStates record on each render while open.
  const presetRows = useMemo(
    () =>
      presets.map((preset) => ({
        preset,
        enabledCount: Object.values(preset.modStates).filter(Boolean).length,
        totalCount: Object.keys(preset.modStates).length,
      })),
    [presets]
  );

  if (!isOpen) return null;

  // ── Standard Presets Handlers ──────────────────────────────────────────────

  const handleSaveCurrent = () => {
    const name = nameInput.trim();
    if (!name) return;

    const modStates: Record<string, boolean> = {};
    for (const m of mods) {
      modStates[m.id] = m.enabled;
    }
    const order = mods.map((m) => m.id);

    const newPreset: ModPreset = {
      id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      createdAt: Date.now(),
      gameId: game.id,
      modStates,
      order,
    };

    const next = [...presets.filter((p) => p.name.toLowerCase() !== name.toLowerCase()), newPreset];
    saveGamePresets(game.id, next);
    setPresets(next);
    void invoke("mods_profile_save", {
      profile: {
        id: newPreset.id,
        gameId: game.id,
        name: newPreset.name,
        modStates: newPreset.modStates,
        loadOrder: newPreset.order ?? [],
        createdAt: newPreset.createdAt,
        updatedAt: newPreset.createdAt,
      },
    });
    setNameInput("");
    showToast(t("mods.presets.saved", { name }), "success");
  };

  const handleApply = async (preset: ModPreset) => {
    setBusy(true);
    try {
      await onApplyPreset(preset);
      showToast(t("mods.presets.applied", { name: preset.name }), "success");
      onClose();
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = (preset: ModPreset) => {
    const next = presets.filter((p) => p.id !== preset.id);
    saveGamePresets(game.id, next);
    setPresets(next);
    void invoke("mods_profile_delete", { profileId: preset.id });
    showToast(t("mods.presets.deleted", { name: preset.name }), "info");
  };

  const handleExport = (preset: ModPreset) => {
    setExportPreset(preset);
  };

  const handleImport = () => {
    const input = prompt(t("mods.presets.importPrompt"));
    if (!input) return;
    try {
      const parsed = JSON.parse(input) as ModPreset;
      if (parsed.name && parsed.modStates) {
        const imported: ModPreset = {
          ...parsed,
          id: `preset_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          gameId: game.id,
        };
        const next = [...presets, imported];
        saveGamePresets(game.id, next);
        setPresets(next);
        // Mirror to the DB like handleSaveCurrent does: the reopen fetch
        // replaces the local list with DB rows, so a localStorage-only
        // import would vanish on the next open.
        void invoke("mods_profile_save", {
          profile: {
            id: imported.id,
            gameId: game.id,
            name: imported.name,
            modStates: imported.modStates,
            loadOrder: imported.order ?? [],
            createdAt: imported.createdAt || Date.now(),
            updatedAt: imported.createdAt || Date.now(),
          },
        });
        showToast(t("mods.presets.imported"), "success");
      }
    } catch {
      showToast(t("mods.installFailed", { error: "Invalid JSON" }), "error");
    }
  };

  // ── MO2 Profiles Handlers ──────────────────────────────────────────────────

  const handleCreateMo2Profile = async () => {
    if (!mo2 || !mo2NewName.trim()) return;
    const name = mo2NewName.trim();
    setMo2Busy(true);
    try {
      await mo2.createProfile(name, mo2CloneFrom || undefined);
      showToast(t("mods.presets.mo2ProfileCreated", { name }), "success");
      setMo2NewName("");
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setMo2Busy(false);
    }
  };

  const handleSwitchMo2Profile = async (profileName: string) => {
    if (!mo2) return;
    setMo2Busy(true);
    try {
      await mo2.switchProfile(profileName);
      showToast(t("mods.presets.switchedToProfile", { name: profileName }), "success");
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setMo2Busy(false);
    }
  };

  const handleDeleteMo2Profile = async (profileName: string) => {
    if (!mo2) return;
    if (!window.confirm(t("mods.presets.deleteMo2ProfileConfirm", { name: profileName }))) {
      return;
    }
    setMo2Busy(true);
    try {
      await mo2.deleteProfile(profileName);
      showToast(t("mods.presets.deleted", { name: profileName }), "info");
    } catch (e) {
      showToast(String(e), "error");
    } finally {
      setMo2Busy(false);
    }
  };

  return (
    <>
      {createPortal(
    <div className="mods-modal-backdrop" onClick={onClose}>
      <div
        className="mods-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mods-presets-title"
      >
        <div className="mods-modal-header">
          <div>
            <h3 id="mods-presets-title">{t("mods.presets.title")}</h3>
            <p className="mods-modal-subtitle">{t("mods.presets.subtitle")}</p>
          </div>
          <Button variant="ghost" size="sm" iconOnly leftIcon={<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>} type="button" onClick={onClose} title={t("common.close")} aria-label={t("common.close")}></Button>
        </div>

        {/* Tab Switcher if MO2 is detected */}
        {hasMo2 && (
          <div className="mods-presets-type-tabs">
            <button
              type="button"
              className={`mods-presets-tab ${activeTab === "mo2" ? "active" : ""}`}
              onClick={() => setActiveTab("mo2")}
            >
              <span className="mo2-tag-mini">MO2</span>
              {t("mods.presets.mo2Profiles")}
              <span className="mods-tab-count-pill">
                {mo2?.selectedInstance?.profiles.length ?? 0}
              </span>
            </button>
            <button
              type="button"
              className={`mods-presets-tab ${activeTab === "standard" ? "active" : ""}`}
              onClick={() => setActiveTab("standard")}
            >
              {t("mods.presets.standardPresets")}
              <span className="mods-tab-count-pill">{presets.length}</span>
            </button>
          </div>
        )}

        {activeTab === "mo2" && hasMo2 && mo2?.selectedInstance ? (
          <>
            {/* Create MO2 Profile Section */}
            <div className="mods-presets-save-box">
              <label htmlFor="mo2-profile-name-input" className="mods-presets-label">
                {t("mods.presets.createMo2Profile")}
              </label>
              <div className="mods-presets-input-row">
                <input
                  id="mo2-profile-name-input"
                  type="text"
                  className="mods-presets-input"
                  placeholder={t("mods.presets.mo2ProfileNamePlaceholder")}
                  value={mo2NewName}
                  onChange={(e) => setMo2NewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreateMo2Profile();
                  }}
                />
                <select
                  aria-label={t("mods.presets.cloneFrom")}
                  className="mods-presets-clone-select"
                  value={mo2CloneFrom}
                  onChange={(e) => setMo2CloneFrom(e.target.value)}
                  title={t("mods.presets.cloneFrom")}
                >
                  <option value="">{t("mods.presets.cloneEmpty")}</option>
                  {mo2.selectedInstance.profiles.map((p) => (
                    <option key={p} value={p}>
                      {t("mods.presets.cloneFrom")}: {p}
                    </option>
                  ))}
                </select>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleCreateMo2Profile()}
                  disabled={!mo2NewName.trim() || mo2Busy}
                  isLoading={mo2Busy}
                >
                  {t("mods.presets.save")}
                </Button>
              </div>
            </div>

            {/* MO2 Profiles List */}
            <div className="mods-presets-list-wrap">
              <div className="mods-presets-list-header">
                <span>
                  {t("mods.presets.mo2Profiles")} ({mo2.selectedInstance.profiles.length})
                </span>
                <span className="mo2-instance-subtext">{mo2.selectedInstance.name}</span>
              </div>

              <div className="mods-presets-list">
                {mo2.selectedInstance.profiles.map((p) => {
                  const isActive = p.toLowerCase() === (mo2.selectedProfile || "").toLowerCase();
                  return (
                    <div
                      key={p}
                      className={`mods-preset-item ${isActive ? "active-mo2-profile" : ""}`}
                    >
                      <div className="mods-preset-info">
                        <div className="mods-preset-title-line">
                          <span className="mods-preset-name">{p}</span>
                          {isActive && (
                            <span className="mo2-active-badge">
                              {t("mods.presets.activeProfile")}
                            </span>
                          )}
                        </div>
                        <span className="mods-preset-meta">
                          {isActive
                            ? t("mods.enabledCount", {
                                enabled: String(mo2.details?.activeModCount ?? 0),
                                total: String(mo2.details?.totalModCount ?? 0),
                              })
                            : t("mods.presets.inactiveProfile")}
                        </span>
                      </div>
                      <div className="mods-preset-actions">
                        {!isActive ? (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleSwitchMo2Profile(p)}
                            disabled={mo2Busy}
                          >
                            {t("mods.presets.switchProfile")}
                          </Button>
                        ) : (
                          <span className="mo2-current-tag">
                            {t("mods.presets.current")}
                          </span>
                        )}
                        {!isActive && p.toLowerCase() !== "default" && (
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => void handleDeleteMo2Profile(p)}
                            disabled={mo2Busy}
                            title={t("mods.presets.delete")}
                            aria-label={t("mods.presets.delete")}
                          >
                            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            {/* Standard Presets Save Current Section */}
            <div className="mods-presets-save-box">
              <label htmlFor="preset-name-input" className="mods-presets-label">
                {t("mods.presets.saveCurrent")}
              </label>
              <div className="mods-presets-input-row">
                <input
                  id="preset-name-input"
                  type="text"
                  className="mods-presets-input"
                  placeholder={t("mods.presets.namePlaceholder")}
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveCurrent();
                  }}
                />
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleSaveCurrent}
                  disabled={!nameInput.trim()}
                >
                  {t("mods.presets.save")}
                </Button>
              </div>
            </div>

            {/* Standard Presets List */}
            <div className="mods-presets-list-wrap">
              <div className="mods-presets-list-header">
                <span>{t("mods.presets")} ({presets.length})</span>
                <Button variant="ghost" size="sm" onClick={handleImport}>
                  {t("mods.presets.import")}
                </Button>
              </div>

              {presets.length === 0 ? (
                <div className="mods-presets-empty">{t("mods.presets.noPresets")}</div>
              ) : (
                <div className="mods-presets-list">
                  {presetRows.map(({ preset: p, enabledCount: activeCount, totalCount }) => {
                    return (
                      <div key={p.id} className="mods-preset-item">
                        <div className="mods-preset-info">
                          <span className="mods-preset-name">{p.name}</span>
                          <span className="mods-preset-meta">
                            {t("mods.enabledCount", {
                              enabled: String(activeCount),
                              total: String(totalCount),
                            })} · {p.createdAt ? formatDate(p.createdAt, language) : "—"}
                          </span>
                        </div>
                        <div className="mods-preset-actions">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleApply(p)}
                            isLoading={busy}
                          >
                            {t("mods.presets.apply")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleExport(p)}
                            title={t("mods.presets.export")}
                            aria-label={t("mods.presets.export")}
                          >
                            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                            </svg>
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => handleDelete(p)}
                            title={t("mods.presets.delete")}
                            aria-label={t("mods.presets.delete")}
                          >
                            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <polyline points="3 6 5 6 21 6" />
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                            </svg>
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
      )}

      <ModPresetExportModal
        open={exportPreset !== null}
        onClose={() => setExportPreset(null)}
        preset={exportPreset}
        gameName={game.name}
      />
    </>
  );
}

export default memo(ModPresetsModal);
