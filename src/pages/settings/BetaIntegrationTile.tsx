import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui";
import { useLanguage } from "../../context/LanguageContext";
import { formatDateTime } from "../../utils/localeFormat";
import IntegrationTile from "./IntegrationTile";
import { BetaToggle } from "./IntegrationToggles";
import type { useBetaIntegration } from "./useBetaIntegration";

type Integration = ReturnType<typeof useBetaIntegration>;

interface BetaIntegrationTileProps {
  /** Anchor id (`integration-battlenet`, …). */
  id: string;
  /** Brand class for the tile accent (`battlenet`, `ea`, `xbox`, `itch`). */
  brand: string;
  icon: ReactNode;
  /** Human-readable store name used as the `{store}` i18n placeholder. */
  storeName: string;
  integration: Integration;
  /** False when the store's backend commands are still stubs. */
  available: boolean;
  /** Whether this store already imported games into the library. */
  hasImportedGames: boolean;
  /** Link-aware count of this store's games, shown on the Remove button. */
  removeCount?: number;
  open: boolean;
  onToggle: () => void;
  /** Open the confirm modal that wipes this store's imported games. */
  onRemoveGames: () => void;
  /** Open the confirm modal that disconnects the account. */
  onConfirmDisconnect: () => void;
}

/**
 * BetaIntegrationTile — one experimental store rendered through the
 * shared `IntegrationTile` shell. The distinguishing features are the
 * always-visible "Beta" badge and the permanent warning note; everything
 * else (connect / sync / disconnect / import toggles) mirrors the
 * first-party integrations. Stores whose backend is still a stub render
 * an explicit "not available" state instead of dead actions.
 */
export default function BetaIntegrationTile({
  id,
  brand,
  icon,
  storeName,
  integration,
  available,
  hasImportedGames,
  removeCount,
  open,
  onToggle,
  onRemoveGames,
  onConfirmDisconnect,
}: BetaIntegrationTileProps) {
  const { t, language } = useLanguage();
  const {
    auth,
    settings,
    syncResult,
    isLoggingIn,
    isSyncing,
    handleLogin,
    handleSync,
    updateSetting,
    saveApiKey,
  } = integration;

  // itch.io API-key entry (shown only while no key is stored backend-side).
  const [itchApiKey, setItchApiKey] = useState("");
  const [savingItchApiKey, setSavingItchApiKey] = useState(false);
  const hasStoredItchApiKey = Boolean(settings.hasApiKey ?? settings.apiKey);

  async function handleSaveItchApiKey() {
    setSavingItchApiKey(true);
    try {
      if (await saveApiKey(itchApiKey)) setItchApiKey("");
    } finally {
      setSavingItchApiKey(false);
    }
  }

  const removeGamesButton = (
    <Button
      variant="danger"
      onClick={onRemoveGames}
      disabled={removeCount !== undefined && removeCount <= 0}
    >
      {removeCount !== undefined
        ? t("settings.integrations.removeGamesCount", { count: removeCount })
        : t("settings.integrations.removeGames")}
    </Button>
  );

  return (
    <IntegrationTile
      brand={brand}
      id={id}
      icon={icon}
      name={
        <>
          <span>{storeName}</span>
          <span className="integration-badge beta">{t("settings.beta.badge")}</span>
        </>
      }
      description={t("settings.beta.integrationDesc", { store: storeName })}
      connected={available && auth.isAuthenticated}
      badgeLabel={t("settingsPage.connected")}
      username={auth.username || undefined}
      lastSyncSec={auth.lastSync || undefined}
      lastResult={
        isSyncing
          ? "syncing"
          : syncResult
            ? syncResult.success
              ? "success"
              : "error"
            : null
      }
      health={
        !available || !auth.isAuthenticated
          ? "disconnected"
          : syncResult && !syncResult.success
            ? "attention"
            : "ok"
      }
      syncing={isSyncing}
      status={
        !available ? (
          <>
            <p className="connect-prompt">{t("settings.beta.unavailable")}</p>
            <p className="auth-note">{t("settings.beta.unavailableHint")}</p>
          </>
        ) : auth.isAuthenticated ? (
          <div className="auth-status">
            {t("settings.beta.connected", {
              store: storeName,
              display: auth.username ? ` ${auth.username}` : "",
            })}
          </div>
        ) : (
          <p className="connect-prompt">
            {t("settings.beta.connectPrompt", { store: storeName })}
          </p>
        )
      }
      note={available ? t("settings.beta.warning") : undefined}
      actions={
        !available ? (
          // Nothing to connect or sync until the backend lands; keep the
          // cleanup action only for games an older build may have imported.
          hasImportedGames ? (
            removeGamesButton
          ) : undefined
        ) : (
          <>
            {auth.isAuthenticated ? (
              <Button variant="primary" onClick={() => void handleSync()} isLoading={isSyncing}>
                {t("settings.integrations.syncLibrary")}
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => void handleLogin()}
                isLoading={isLoggingIn}
              >
                {t("settings.beta.connect", { store: storeName })}
              </Button>
            )}
            {removeGamesButton}
          </>
        )
      }
      result={
        available && syncResult && (
          <div className={`sync-result ${syncResult.success ? "success" : "error"}`}>
            {syncResult.success
              ? `✓ ${t("settings.beta.syncedAll", {
                  store: storeName,
                  games: syncResult.gamesImported,
                })}`
              : `✗ ${syncResult.errors?.[0] || t("settings.sync.failed")}`}
            {syncResult.success && syncResult.note && (
              <p className="sync-result-note">{syncResult.note}</p>
            )}
          </div>
        )
      }
      lastSync={
        auth.lastSync ? (
          <p className="sync-result-time">
            {t("settingsPage.lastSync", {
              time: formatDateTime(auth.lastSync * 1000, language),
            })}
          </p>
        ) : undefined
      }
      dangerZone={
        available &&
        auth.isAuthenticated && (
          <div className="danger-zone">
            <p className="danger-zone-text">
              {t("settings.beta.disconnectNote", { store: storeName })}
            </p>
            <Button variant="danger" size="sm" onClick={onConfirmDisconnect}>
              {t("settings.disconnect")}
            </Button>
          </div>
        )
      }
      open={open}
      onToggle={onToggle}
      helpArticle="beta-stores"
      expandLabel={t("settings.aria.expand", { name: storeName })}
      collapseLabel={t("settings.aria.collapse", { name: storeName })}
    >
      {available && (
        <>
          {brand === "itch" && !hasStoredItchApiKey && (
            <div className="integration-tile-form">
              <label className="settings-control">
                <div className="settings-label-row">
                  <span className="settings-label">
                    {t("settings.integrations.itchApiKey")}
                  </span>
                </div>
                <div className="settings-input-group">
                  <input
                    type="password"
                    className="settings-input"
                    value={itchApiKey}
                    onChange={(e) => setItchApiKey(e.target.value)}
                    autoComplete="new-password"
                    disabled={savingItchApiKey}
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => void handleSaveItchApiKey()}
                    disabled={!itchApiKey.trim() || savingItchApiKey}
                    isLoading={savingItchApiKey}
                  >
                    {t("common.save")}
                  </Button>
                </div>
                <p className="settings-helper-text">
                  {t("settings.integrations.itchApiKeyHint")}
                </p>
              </label>
            </div>
          )}
          <div className="humble-settings-grid">
          <BetaToggle
            label={t("settings.beta.toggleConnect")}
            hint={t("settings.beta.toggleConnectHint", { store: storeName })}
            checked={settings.connectAccount}
            disabled={!auth.isAuthenticated}
            onChange={(v) => void updateSetting("connectAccount", v)}
          />
          <BetaToggle
            label={t("settings.beta.toggleImportInstalled")}
            hint={t("settings.beta.toggleImportInstalledHint")}
            checked={settings.importInstalledGames}
            disabled={!auth.isAuthenticated}
            onChange={(v) => void updateSetting("importInstalledGames", v)}
          />
          <BetaToggle
            label={t("settings.beta.toggleImportUninstalled")}
            hint={t("settings.beta.toggleImportUninstalledHint")}
            checked={settings.importUninstalledGames}
            disabled={!auth.isAuthenticated}
            onChange={(v) => void updateSetting("importUninstalledGames", v)}
          />
          </div>
        </>
      )}
    </IntegrationTile>
  );
}
