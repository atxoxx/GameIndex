import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import { Badge, Button, ConfirmModal } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { formatBytes } from "../types";
import { useCompatibility } from "../CompatibilityContext";

/** Mirrors `ShaderCacheUsage` in electron/main/features/compatibility/shaderCache.ts. */
interface ShaderCacheDirInfo {
  path: string;
  kind: "dxvk" | "vkd3d" | "mixed";
  scope: "shared" | "prefix";
  prefixPath: string | null;
  exists: boolean;
  sizeBytes: number;
  fileCount: number;
}

interface ShaderCacheUsage {
  totalBytes: number;
  totalFiles: number;
  sharedBytes: number;
  prefixBytes: number;
  sharedDir: string;
  sharedDirConfigured: boolean;
  prefixesScanned: number;
  cacheDirs: ShaderCacheDirInfo[];
}

interface ClearShaderCacheResult {
  totalBytesFreed: number;
  totalFilesRemoved: number;
  skippedDirs: Array<{ path: string; reason: string }>;
}

export function GraphicsSubtab() {
  const { t } = useLanguage();
  const { settings, updateSettings } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-graphics"
        helpArticle="graphics-flags" helpHeading="performance-toggles"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionGraphics")}
        desc={t("settings.compatibility.sectionGraphicsDesc")}
      >
        <div className="settings-launcher-grid">
          <SettingsToggleCard
            title={t("compatibility.enableDxvk")}
            desc={t("compatibility.enableDxvkDesc")}
            checked={settings.enableDxvk}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableDxvk: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableVkd3d")}
            desc={t("compatibility.enableVkd3dDesc")}
            checked={settings.enableVkd3d}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableVkd3d: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableVkd3dDescriptorHeap")}
            desc={t("compatibility.enableVkd3dDescriptorHeapDesc")}
            checked={settings.enableVkd3dDescriptorHeap}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableVkd3dDescriptorHeap: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableDxvkNvapi")}
            desc={t("compatibility.enableDxvkNvapiDesc")}
            checked={settings.enableDxvkNvapi}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableDxvkNvapi: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableDxvkAsync")}
            desc={t("compatibility.enableDxvkAsyncDesc")}
            checked={settings.enableDxvkAsync}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableDxvkAsync: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.precompileShadersAfterInstall")}
            desc={t("compatibility.precompileShadersAfterInstallDesc")}
            checked={settings.precompileShadersAfterInstall}
            onChange={(v) => updateSettings((prev) => ({ ...prev, precompileShadersAfterInstall: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableSharedShaderCache")}
            desc={t("compatibility.enableSharedShaderCacheDesc")}
            checked={settings.enableSharedShaderCache}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableSharedShaderCache: v }))}
          />

          {/* DXVK HUD Option */}
          <div className="settings-behavior-card">
            <div className="settings-control">
              <label className="settings-label" htmlFor="compat-dxvk-hud">
                {t("compatibility.dxvkHud")}
              </label>
              <p className="settings-helper-lead">{t("compatibility.dxvkHudDesc")}</p>
              <select
                id="compat-dxvk-hud"
                className="settings-select"
                style={{ marginTop: "var(--space-xs)" }}
                value={settings.customEnvironmentVariables["DXVK_HUD"] || ""}
                onChange={(e) => {
                  const val = e.target.value;
                  updateSettings((prev) => {
                    const copy = { ...prev.customEnvironmentVariables };
                    if (val) copy["DXVK_HUD"] = val;
                    else delete copy["DXVK_HUD"];
                    return { ...prev, customEnvironmentVariables: copy };
                  });
                }}
              >
                <option value="">{t("compatibility.hudDisabled")}</option>
                <option value="fps">{t("compatibility.hudFpsOnly")}</option>
                <option value="fps,devinfo,memory">{t("compatibility.hudStandard")}</option>
                <option value="full">{t("compatibility.hudFull")}</option>
                <option value="compiler">{t("compatibility.hudCompilerOnly")}</option>
              </select>
            </div>
          </div>

          {/* Virtual Desktop Option */}
          <div className="settings-behavior-card">
            <div className="settings-control">
              <label className="settings-label">{t("compatibility.virtualDesktop")}</label>
              <p className="settings-helper-lead">{t("compatibility.virtualDesktopDesc")}</p>
              <div style={{ display: "flex", gap: "var(--space-md)", alignItems: "center", marginTop: "var(--space-xs)" }}>
                <input
                  type="checkbox"
                  id="compat-virtual-desktop"
                  checked={settings.virtualDesktop}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, virtualDesktop: e.target.checked }))}
                />
                <label htmlFor="compat-virtual-desktop" style={{ fontSize: "var(--text-md)", cursor: "pointer" }}>
                  {t("compatibility.enableVirtualDesktop")}
                </label>
              </div>
              {settings.virtualDesktop && (
                <input
                  type="text"
                  className="settings-input"
                  style={{ marginTop: "var(--space-xs)" }}
                  placeholder="1920x1080"
                  value={settings.virtualDesktopRes || "1920x1080"}
                  onChange={(e) => updateSettings((prev) => ({ ...prev, virtualDesktopRes: e.target.value }))}
                />
              )}
            </div>
          </div>
        </div>

        <ShaderCachePanel />
      </SettingsSection>
    </div>
  );
}

function shaderCacheKindLabel(kind: ShaderCacheDirInfo["kind"]): string {
  if (kind === "dxvk") return "DXVK";
  if (kind === "vkd3d") return "VKD3D";
  return "DXVK+VKD3D";
}

/**
 * DXVK/VKD3D shader-cache panel: total size (shared folder + per-prefix
 * caches), the shared-folder setting, and a size-confirmed clear. All
 * paths are resolved by the backend (`get_shader_cache_usage` /
 * `clear_shader_cache` take no path arguments), so this panel can never
 * point the backend at arbitrary folders.
 */
function ShaderCachePanel() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { settings, updateSettings } = useCompatibility();

  const [usage, setUsage] = useState<ShaderCacheUsage | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [dirDraft, setDirDraft] = useState(settings.sharedShaderCacheDir ?? "");

  const fetchUsage = useCallback(async (announceError = false) => {
    setLoadingUsage(true);
    try {
      const result = await invoke<ShaderCacheUsage>("get_shader_cache_usage");
      setUsage(result);
    } catch (err) {
      console.error("Failed to measure shader cache", err);
      if (announceError) {
        showToast(t("compatibility.shaderCacheUsageFailed", { error: String(err) }), "error");
      }
    } finally {
      setLoadingUsage(false);
    }
  }, [showToast, t]);

  // Measure on mount and whenever the toggle/shared dir changes (the
  // resolved shared dir and the env targets depend on both).
  const sharedCacheEnabled = settings.enableSharedShaderCache;
  const sharedCacheDir = settings.sharedShaderCacheDir;
  useEffect(() => {
    void fetchUsage();
  }, [fetchUsage, sharedCacheEnabled, sharedCacheDir]);

  useEffect(() => {
    setDirDraft(settings.sharedShaderCacheDir ?? "");
  }, [settings.sharedShaderCacheDir]);

  const commitDirDraft = () => {
    const trimmed = dirDraft.trim();
    const next = trimmed ? trimmed : null;
    if (next !== (settings.sharedShaderCacheDir ?? null)) {
      updateSettings((prev) => ({ ...prev, sharedShaderCacheDir: next }));
    }
  };

  const handleBrowseDir = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: t("compatibility.selectSharedShaderCacheDir"),
      });
      if (selected && typeof selected === "string") {
        setDirDraft(selected);
        updateSettings((prev) => ({ ...prev, sharedShaderCacheDir: selected }));
      }
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      const result = await invoke<ClearShaderCacheResult>("clear_shader_cache");
      showToast(
        t("compatibility.shaderCacheCleared", { size: formatBytes(result.totalBytesFreed) }),
        "success",
      );
      setConfirmOpen(false);
      await fetchUsage();
    } catch (err) {
      showToast(t("compatibility.clearShaderCacheFailed", { error: String(err) }), "error");
    } finally {
      setClearing(false);
    }
  };

  const existingDirs = (usage?.cacheDirs ?? [])
    .filter((dir) => dir.exists)
    .sort((a, b) => b.sizeBytes - a.sizeBytes);
  const visibleDirs = existingDirs.slice(0, 12);
  const totalBytes = usage?.totalBytes ?? 0;

  return (
    <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
      <div className="settings-control">
        <label className="settings-label" htmlFor="compat-shared-shader-cache-dir">
          {t("compatibility.sharedShaderCacheDir")}
        </label>
        <p className="settings-helper-lead">{t("compatibility.sharedShaderCacheDirDesc")}</p>
        <div style={{ display: "flex", gap: "var(--space-sm)", marginTop: "var(--space-xs)" }}>
          <input
            type="text"
            id="compat-shared-shader-cache-dir"
            className="settings-input"
            style={{ flex: 1 }}
            placeholder={usage?.sharedDir ?? ""}
            value={dirDraft}
            onChange={(e) => setDirDraft(e.target.value)}
            onBlur={commitDirDraft}
          />
          <Button variant="secondary" size="sm" onClick={() => void handleBrowseDir()}>
            {t("compatibility.selectSharedShaderCacheDir")}
          </Button>
        </div>
        {usage && (
          <p className="settings-helper-lead" style={{ marginTop: "var(--space-xs)" }}>
            {t("compatibility.shaderCacheTotal")}: <strong>{formatBytes(usage.totalBytes)}</strong>
            {" · "}
            {usage.totalFiles} {t("compatibility.shaderCacheFiles")}
            {" · "}
            {t("compatibility.shaderCacheShared")}: {formatBytes(usage.sharedBytes)}
            {" · "}
            {t("compatibility.shaderCachePerPrefix")}: {formatBytes(usage.prefixBytes)}
            {" · "}
            {usage.prefixesScanned} {t("compatibility.shaderCacheDirsScanned")}
          </p>
        )}
        {loadingUsage && !usage && (
          <p className="settings-helper-lead">{t("compatibility.shaderCacheLoading")}</p>
        )}
        {visibleDirs.length > 0 && (
          <div style={{ marginTop: "var(--space-sm)", display: "grid", gap: "var(--space-xs)" }}>
            {visibleDirs.map((dir) => (
              <div
                key={dir.path}
                style={{
                  display: "flex",
                  gap: "var(--space-md)",
                  alignItems: "baseline",
                  fontSize: "var(--text-sm)",
                }}
              >
                <Badge variant="accent">{shaderCacheKindLabel(dir.kind)}</Badge>
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={dir.path}>
                  {dir.scope === "shared"
                    ? t("compatibility.shaderCacheShared")
                    : (dir.prefixPath?.split(/[\\/]/).pop() ?? dir.prefixPath ?? "")}
                  {" — "}
                  {dir.path}
                </span>
                <span>{formatBytes(dir.sizeBytes)}</span>
              </div>
            ))}
            {existingDirs.length > visibleDirs.length && (
              <span className="settings-helper-lead">+{existingDirs.length - visibleDirs.length}</span>
            )}
          </div>
        )}
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-sm)", marginTop: "var(--space-md)" }}>
          <Button
            variant="secondary"
            size="sm"
            disabled={loadingUsage}
            onClick={() => void fetchUsage(true)}
          >
            {t("common.refresh")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={loadingUsage || clearing || totalBytes === 0}
            onClick={() => setConfirmOpen(true)}
          >
            {t("compatibility.clearShaderCache")}
          </Button>
        </div>
      </div>

      {confirmOpen && (
        <ConfirmModal
          open={true}
          title={t("compatibility.clearShaderCacheConfirmTitle")}
          message={t("compatibility.clearShaderCacheConfirmDesc", {
            size: formatBytes(totalBytes),
            files: usage?.totalFiles ?? 0,
          })}
          warning={t("compatibility.clearShaderCacheConfirmWarning")}
          confirmLabel={t("compatibility.clearShaderCache")}
          cancelLabel={t("common.cancel")}
          busy={clearing}
          onConfirm={() => void handleClear()}
          onCancel={() => setConfirmOpen(false)}
        />
      )}
    </div>
  );
}
