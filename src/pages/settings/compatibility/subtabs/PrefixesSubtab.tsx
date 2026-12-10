import { invoke } from "@tauri-apps/api/core";
import {
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  HardDrive,
  Layers,
  Loader2,
  Package,
  Plus,
  Power,
  RefreshCw,
  Search,
  Sliders,
  Terminal,
  Trash2,
  X,
} from "lucide-react";

import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import { formatDate } from "../../../../utils/localeFormat";
import { Button, Badge, ConfirmModal } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { formatBytes, QUICK_WINETRICKS_PACKAGES } from "../types";
import { useCompatibility } from "../CompatibilityContext";

export function PrefixesSubtab() {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const {
    settings,
    runners,
    prefixes,
    loadingPrefixes,
    prefixSearch,
    prefixFilter,
    prefixSort,
    filteredPrefixes,
    totalPrefixStorage,
    healthyPrefixCount,
    win64Count,
    win32Count,
    createPrefixOpen,
    newPrefixName,
    newPrefixCustomPath,
    newPrefixPath,
    newPrefixArch,
    newPrefixRunner,
    creatingPrefix,
    duplicateTarget,
    duplicateName,
    duplicatingPrefix,
    deleteTarget,
    deletingPrefix,
    clearTarget,
    clearingPrefix,
    quickVerbsTarget,
    installingVerb,
    activeDropdownPrefixId,
    activeFolderDropdownId,
    killingWineserver,
    setPrefixSearch,
    setPrefixFilter,
    setPrefixSort,
    setCreatePrefixOpen,
    setNewPrefixName,
    setNewPrefixCustomPath,
    setNewPrefixPath,
    setNewPrefixArch,
    setNewPrefixRunner,
    setDuplicateTarget,
    setDuplicateName,
    setDeleteTarget,
    setClearTarget,
    setQuickVerbsTarget,
    setActiveDropdownPrefixId,
    setActiveFolderDropdownId,
    fetchPrefixes,
    handleKillAllWineservers,
    handleImportPrefix,
    handleOpenPrefixFolder,
    handleRunToolOnPrefix,
    handleSetDefaultPrefix,
    handleCreatePrefix,
    handleDuplicatePrefix,
    handleDeletePrefix,
    handleClearPrefix,
    handleInstallVerb,
  } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-prefixes"
        helpArticle="prefixes" helpHeading="prefix-modes"
        icon={<CompatibilityIcon />}
        title={t("compatibility.subtabPrefixes")}
        desc={t("compatibility.prefixesDesc")}
      >
        {/* KPI Grid */}
        <div className="runner-kpi-grid">
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><Layers size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{prefixes.length}</span>
              <span className="runner-kpi-label">{t("compatibility.totalPrefixes")}</span>
            </div>
          </div>
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><HardDrive size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{formatBytes(totalPrefixStorage)}</span>
              <span className="runner-kpi-label">{t("compatibility.totalPrefixStorage")}</span>
            </div>
          </div>
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><CheckCircle2 size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{healthyPrefixCount}</span>
              <span className="runner-kpi-label">{t("compatibility.healthyPrefixes")}</span>
            </div>
          </div>
          <div className="runner-kpi-card">
            <div className="runner-kpi-icon"><Sliders size={18} /></div>
            <div className="runner-kpi-data">
              <span className="runner-kpi-value">{win64Count} / {win32Count}</span>
              <span className="runner-kpi-label">win64 / win32</span>
            </div>
          </div>
        </div>

        {/* Toolbar */}
        <div className="prefix-toolbar">
          <div className="prefix-toolbar-top">
            <div className="prefix-search-wrap">
              <Search size={14} className="prefix-search-icon" />
              <input
                type="text"
                className="settings-input prefix-search-input"
                placeholder={t("compatibility.searchPrefixes")}
                value={prefixSearch}
                onChange={(e) => setPrefixSearch(e.target.value)}
              />
            </div>

            <div className="prefix-toolbar-actions">
              <Button size="sm" variant="primary" onClick={() => setCreatePrefixOpen(true)}>
                <Plus size={14} /> {t("compatibility.createPrefix")}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleImportPrefix}>
                <FolderPlus size={14} /> {t("compatibility.importPrefix")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => handleOpenPrefixFolder(settings.defaultPrefixBaseDir || "", "")}>
                <FolderOpen size={14} /> {t("compatibility.openPrefixBase")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => fetchPrefixes()}>
                <RefreshCw size={14} className={loadingPrefixes ? "runner-spin" : ""} /> {t("compatibility.refreshPrefixes")}
              </Button>
              <Button size="sm" variant="ghost" onClick={handleKillAllWineservers} disabled={killingWineserver}>
                <Power size={14} /> {t("compatibility.killWineserver")}
              </Button>
            </div>
          </div>

          <div className="prefix-toolbar-bottom">
            <div className="prefix-filter-group">
              {(["all", "games", "standalone", "win64", "win32"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`prefix-filter-pill ${prefixFilter === f ? "active" : ""}`}
                  onClick={() => setPrefixFilter(f)}
                >
                  {t(`compatibility.filter${f === "all" ? "AllPrefixes" : f === "games" ? "GameLinked" : f === "standalone" ? "Standalone" : f === "win64" ? "Win64" : "Win32"}`)}
                </button>
              ))}
            </div>

            <select
              className="settings-select prefix-sort-select"
              value={prefixSort}
              onChange={(e) => setPrefixSort(e.target.value as typeof prefixSort)}
            >
              <option value="name">{t("compatibility.sortPrefixName")}</option>
              <option value="size">{t("compatibility.sortPrefixSize")}</option>
              <option value="date">{t("compatibility.sortPrefixDate")}</option>
              <option value="games">{t("compatibility.sortPrefixGames")}</option>
            </select>
          </div>
        </div>

        {/* Prefix Cards */}
        {loadingPrefixes ? (
          <div className="runner-loading-state" style={{ padding: "var(--space-xl)", textAlign: "center" }}>
            <Loader2 size={24} className="spin" style={{ margin: "0 auto" }} />
          </div>
        ) : filteredPrefixes.length === 0 ? (
          <div className="runner-empty-state" style={{ padding: "var(--space-xl)", textAlign: "center" }}>
            <Package size={36} style={{ color: "var(--color-text-muted)", margin: "0 auto var(--space-sm)" }} />
            <p style={{ color: "var(--color-text-muted)", margin: 0 }}>
              {prefixes.length === 0
                ? t("compatibility.noPrefixesDetected")
                : t("compatibility.noPrefixesMatching")}
            </p>
            {prefixes.length === 0 && (
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-xs)", margin: "var(--space-xs) 0 0" }}>
                {t("compatibility.createFirstPrefix")}
              </p>
            )}
          </div>
        ) : (
          <div className="prefix-cards-container">
            {filteredPrefixes.map((p) => (
              <div key={p.id} className="prefix-card">
                <div className="prefix-card-header">
                  <div className="prefix-card-identity">
                    <div className="prefix-card-title-row">
                      <span className={`prefix-health-indicator ${p.isValid ? "is-valid" : "is-invalid"}`} />
                      <span className="prefix-card-name">{p.name}</span>
                      <Badge variant={p.arch === "win64" ? "info" : "warning"} size="sm">{p.arch}</Badge>
                      {p.isProton && <Badge variant="accent" size="sm">Proton</Badge>}
                      {p.isDefaultBase && <Badge variant="default" size="sm">{t("compatibility.badgeDefault")}</Badge>}
                      {settings.defaultPrefix === p.path && (
                        <Badge variant="success" size="sm" dot>{t("compatibility.activeDefault")}</Badge>
                      )}
                      {p.isCustom && <Badge variant="default" size="sm">{t("compatibility.badgeCustom")}</Badge>}
                      {p.winVersion && <Badge variant="default" size="sm">{p.winVersion}</Badge>}
                    </div>
                    <div className="prefix-card-meta">
                      <span className="prefix-card-path" title={p.path}>
                        {p.path}
                      </span>
                      <span className="prefix-card-stat">
                        <HardDrive size={12} /> {formatBytes(p.sizeBytes || 0)}
                      </span>
                      {p.lastModified && (
                        <span className="prefix-card-stat">
                          {formatDate(p.lastModified * 1000, language)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Games linked to this prefix */}
                {p.associatedGames.length > 0 ? (
                  <div className="prefix-games-chips">
                    <Gamepad2 size={13} style={{ color: "var(--color-text-muted)" }} />
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                      {t("compatibility.prefixCardGames", { count: p.associatedGames.length })}:
                    </span>
                    {p.associatedGames.slice(0, 5).map((g) => (
                      <span key={g.id} className="prefix-game-chip">{g.title}</span>
                    ))}
                    {p.associatedGames.length > 5 && (
                      <Badge variant="default" size="sm">+{p.associatedGames.length - 5}</Badge>
                    )}
                  </div>
                ) : (
                  <div className="prefix-games-chips">
                    <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                      {t("compatibility.prefixCardStandalone")}
                    </span>
                  </div>
                )}

                {/* Action Toolbar */}
                <div className="prefix-card-actions">
                  <Button size="sm" variant="ghost" onClick={() => handleRunToolOnPrefix(p.path, "winecfg")}>
                    <Sliders size={13} /> {t("compatibility.runWinecfg")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => handleRunToolOnPrefix(p.path, "winetricks")}>
                    <Terminal size={13} /> {t("compatibility.runWinetricks")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setQuickVerbsTarget(p)}>
                    <Package size={13} /> Packages
                  </Button>

                  {/* Open Folder Dropdown */}
                  <div className="prefix-action-dropdown-wrap">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setActiveFolderDropdownId(activeFolderDropdownId === p.id ? null : p.id)}
                    >
                      <FolderOpen size={13} /> {t("compatibility.openPrefixDir")} <ChevronDown size={11} />
                    </Button>
                    {activeFolderDropdownId === p.id && (
                      <div className="prefix-dropdown-menu">
                        <button className="prefix-dropdown-item" onClick={() => handleOpenPrefixFolder(p.path, "drive_c")}>
                          <FolderOpen size={13} /> {t("compatibility.openDriveC")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleOpenPrefixFolder(p.path, "appdata")}>
                          <FolderOpen size={13} /> {t("compatibility.openAppData")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleOpenPrefixFolder(p.path, "documents")}>
                          <FolderOpen size={13} /> {t("compatibility.openDocuments")}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Tools Dropdown */}
                  <div className="prefix-action-dropdown-wrap">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setActiveDropdownPrefixId(activeDropdownPrefixId === p.id ? null : p.id)}
                    >
                      <Sliders size={13} /> {t("compatibility.prefixTools")} <ChevronDown size={11} />
                    </Button>
                    {activeDropdownPrefixId === p.id && (
                      <div className="prefix-dropdown-menu">
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "regedit")}>
                          <ExternalLink size={13} /> {t("compatibility.runRegedit")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "taskmgr")}>
                          <Layers size={13} /> {t("compatibility.runTaskmgr")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "control")}>
                          <Sliders size={13} /> {t("compatibility.runControl")}
                        </button>
                        <button className="prefix-dropdown-item" onClick={() => handleRunToolOnPrefix(p.path, "cmd")}>
                          <Terminal size={13} /> {t("compatibility.runCmd")}
                        </button>
                      </div>
                    )}
                  </div>

                  <div style={{ flex: 1 }} />

                  {settings.defaultPrefix !== p.path && (
                    <Button size="sm" variant="ghost" onClick={() => handleSetDefaultPrefix(p.path)}>
                      <CheckCircle2 size={13} /> {t("compatibility.setAsDefault")}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => { setDuplicateTarget(p); setDuplicateName(`${p.name}-copy`); }}>
                    <Copy size={13} /> {t("compatibility.duplicatePrefix")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setClearTarget(p)}>
                    <RefreshCw size={13} /> {t("compatibility.clearPrefix")}
                  </Button>
                  {p.isCustom ? (
                    <Button size="sm" variant="ghost" className="prefix-delete-btn" onClick={() => {
                      invoke("unregister_custom_prefix", { path: p.path })
                        .then(async () => {
                          showToast(t("compatibility.deleteSuccess"), "success");
                          if (settings.defaultPrefix === p.path) {
                            await handleSetDefaultPrefix(null);
                          } else {
                            fetchPrefixes();
                          }
                        })
                        .catch((err) => showToast(String(err), "error"));
                    }}>
                      <X size={13} /> {t("compatibility.unregisterPrefix")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" className="prefix-delete-btn" onClick={() => setDeleteTarget(p)}>
                      <Trash2 size={13} /> {t("compatibility.deletePrefix")}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingsSection>

      {/* ── Create Prefix Modal ──────────────────────────────────────────── */}
      {createPrefixOpen && (
        <div className="prefix-modal-backdrop" onClick={() => setCreatePrefixOpen(false)}>
          <div className="prefix-modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">{t("compatibility.createPrefixTitle")}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setCreatePrefixOpen(false)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                {t("compatibility.createPrefixDesc")}
              </p>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.prefixNameLabel")}</label>
                <input
                  type="text"
                  className="settings-input"
                  placeholder={t("compatibility.prefixNamePlaceholder")}
                  value={newPrefixName}
                  onChange={(e) => setNewPrefixName(e.target.value)}
                />
              </div>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.prefixArchLabel")}</label>
                <select
                  className="settings-select"
                  value={newPrefixArch}
                  onChange={(e) => setNewPrefixArch(e.target.value as "win64" | "win32")}
                >
                  <option value="win64">{t("compatibility.prefixArch64")}</option>
                  <option value="win32">{t("compatibility.prefixArch32")}</option>
                </select>
              </div>
              <div className="prefix-modal-field">
                <label style={{ display: "flex", alignItems: "center", gap: "var(--space-xs)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={newPrefixCustomPath}
                    onChange={(e) => setNewPrefixCustomPath(e.target.checked)}
                  />
                  <span className="settings-label" style={{ margin: 0 }}>{t("compatibility.prefixCustomPathToggle")}</span>
                </label>
                {newPrefixCustomPath && (
                  <input
                    type="text"
                    className="settings-input"
                    placeholder={t("compatibility.prefixCustomPathPlaceholder")}
                    value={newPrefixPath}
                    onChange={(e) => setNewPrefixPath(e.target.value)}
                  />
                )}
              </div>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.prefixRunnerLabel")}</label>
                <select
                  className="settings-select"
                  value={newPrefixRunner}
                  onChange={(e) => setNewPrefixRunner(e.target.value)}
                >
                  <option value="">{t("compatibility.prefixRunnerAuto")}</option>
                  {runners.map((r) => (
                    <option key={r.id} value={r.path}>{r.name} {r.version ? `(${r.version})` : ""}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setCreatePrefixOpen(false)}>
                {t("compatibility.cancelInstall")}
              </Button>
              <Button variant="primary" disabled={!newPrefixName.trim() || creatingPrefix} onClick={handleCreatePrefix}>
                {creatingPrefix ? <><Loader2 size={14} className="spin" /> {t("compatibility.creatingPrefix")}</> : <><Plus size={14} /> {t("compatibility.createPrefix")}</>}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Duplicate Prefix Modal ──────────────────────────────────────── */}
      {duplicateTarget !== null && (
        <div className="prefix-modal-backdrop" onClick={() => setDuplicateTarget(null)}>
          <div className="prefix-modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">{t("compatibility.duplicatePrefixTitle")}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setDuplicateTarget(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                {t("compatibility.duplicatePrefixDesc")}
              </p>
              <div className="prefix-modal-field">
                <label className="settings-label">{t("compatibility.newPrefixNameLabel")}</label>
                <input
                  type="text"
                  className="settings-input"
                  value={duplicateName}
                  onChange={(e) => setDuplicateName(e.target.value)}
                />
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setDuplicateTarget(null)}>
                {t("compatibility.cancelInstall")}
              </Button>
              <Button variant="primary" disabled={!duplicateName.trim() || duplicatingPrefix} onClick={handleDuplicatePrefix}>
                {duplicatingPrefix ? <><Loader2 size={14} className="spin" /> {t("compatibility.duplicatingPrefix")}</> : <><Copy size={14} /> {t("compatibility.duplicatePrefix")}</>}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── Delete Prefix Confirm ──────────────────────────────────────── */}
      {deleteTarget !== null && (
        <ConfirmModal
          open={true}
          title={t("compatibility.deletePrefixConfirmTitle")}
          message={t("compatibility.deletePrefixConfirmDesc", {
            name: deleteTarget.name,
            path: deleteTarget.path,
            size: formatBytes(deleteTarget.sizeBytes || 0),
          })}
          warning={
            settings.defaultPrefix === deleteTarget.path
              ? t("compatibility.deleteDefaultPrefixWarning")
              : deleteTarget.associatedGames.length > 0
                ? t("compatibility.deletePrefixWarning", {
                    games: deleteTarget.associatedGames.map((g) => g.title).join(", "),
                  })
                : undefined
          }
          confirmLabel={t("compatibility.deletePrefix")}
          cancelLabel={t("compatibility.cancelInstall")}
          busy={deletingPrefix}
          onConfirm={handleDeletePrefix}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {/* ── Clear Prefix Confirm ───────────────────────────────────────── */}
      {clearTarget !== null && (
        <ConfirmModal
          open={true}
          title={t("compatibility.clearPrefixConfirmTitle")}
          message={t("compatibility.clearPrefixConfirmDesc", { name: clearTarget.name })}
          confirmLabel={t("compatibility.clearPrefix")}
          cancelLabel={t("compatibility.cancelInstall")}
          busy={clearingPrefix}
          onConfirm={handleClearPrefix}
          onCancel={() => setClearTarget(null)}
        />
      )}

      {/* ── Quick Winetricks Packages Modal ────────────────────────────── */}
      {quickVerbsTarget !== null && (
        <div className="prefix-modal-backdrop" onClick={() => setQuickVerbsTarget(null)}>
          <div className="prefix-modal-dialog" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="prefix-modal-header">
              <h3 className="prefix-modal-title">{t("compatibility.quickVerbsTitle")}</h3>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                leftIcon={<X size={18} />}
                onClick={() => setQuickVerbsTarget(null)}
                aria-label={t("common.close")}
                title={t("common.close")}
              ></Button>
            </div>
            <div className="prefix-modal-body">
              <p style={{ color: "var(--color-text-muted)", fontSize: "var(--text-sm)", margin: 0 }}>
                {t("compatibility.quickVerbsDesc", { name: quickVerbsTarget.name })}
              </p>
              <div className="quick-verbs-list">
                {QUICK_WINETRICKS_PACKAGES.map((pkg) => (
                  <div key={pkg.verb} className="quick-verb-item">
                    <div className="quick-verb-info">
                      <span className="quick-verb-code">{pkg.verb}</span>
                      <span className="quick-verb-name">{pkg.name} — {t(pkg.descKey)}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={installingVerb !== null}
                      onClick={() => handleInstallVerb(quickVerbsTarget.path, pkg.verb)}
                    >
                      {installingVerb === pkg.verb
                        ? <Loader2 size={13} className="spin" />
                        : <Download size={13} />}
                      {" "}{t("compatibility.installVerb")}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
            <div className="prefix-modal-footer">
              <Button variant="ghost" onClick={() => setQuickVerbsTarget(null)}>
                {t("compatibility.cancelInstall")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
