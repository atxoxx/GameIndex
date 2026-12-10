import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, ConfirmModal } from "../../components/ui";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import type { ModSourceInfo } from "../../types/mods";

/**
 * Sources whose access is a user-managed API key. Steam Workshop is
 * excluded: it authenticates through the connected Steam account, so it is
 * surfaced as a note instead of a key field.
 */
function usesApiKey(source: ModSourceInfo): boolean {
  return source.requiresCredential && source.id !== "workshop";
}

/**
 * ModSitesSettings — API-key management for every mod site, hosted in
 * Settings → Connections. Keys are validated implicitly on first use and
 * stored in the OS keychain by the Rust backend.
 */
export default function ModSitesSettings() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [sources, setSources] = useState<ModSourceInfo[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [pendingClear, setPendingClear] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  // Validate the stored key with a one-row browse against the mapped
  // game. Sources without a game mapping can't be probed this way, so
  // they say so instead of failing opaquely.
  const handleTest = async (source: ModSourceInfo) => {
    if (!source.externalId) {
      showToast(t("mods.source.testUnavailable", { name: source.name }), "info");
      return;
    }
    setTesting(source.id);
    try {
      await invoke("mods_source_browse", {
        source: source.id,
        externalId: source.externalId,
        query: "",
        sort: "trending",
        page: 1,
        pageSize: 1,
      });
      showToast(t("mods.source.testOk", { name: source.name }), "success");
    } catch (err) {
      showToast(
        t("mods.source.testFailed", { name: source.name, error: String(err) }),
        "error",
      );
    } finally {
      setTesting(null);
    }
  };

  const hasDirtyDraft = Object.values(drafts).some((value) => value.trim().length > 0);
  useEffect(() => {
    if (!hasDirtyDraft) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDirtyDraft]);

  const refresh = useCallback(
    () =>
      invoke<ModSourceInfo[]>("mods_source_status")
        .then(setSources)
        .catch(() => setSources([]))
        .finally(() => setLoading(false)),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSave = async (id: string, key: string) => {
    setSaving(id);
    try {
      await invoke("mods_source_set_credential", { source: id, key });
      setDrafts((d) => ({ ...d, [id]: "" }));
      await refresh();
      showToast(
        key.trim() ? t("mods.source.keySaved") : t("mods.source.keyCleared"),
        "success",
      );
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return <p className="settings-helper-text">{t("common.loading")}</p>;
  }

  const keySources = sources.filter(usesApiKey);
  const workshop = sources.find((s) => s.id === "workshop");

  const pendingClearSource = sources.find((s) => s.id === pendingClear);

  return (
    <>
    <div className="mod-sites-settings">
      {keySources.map((source) => {
        const draft = drafts[source.id] ?? "";
        const isSaving = saving === source.id;
        return (
          <div className="mod-sites-settings__row" key={source.id}>
            <div className="settings-label-row">
              <span className="settings-label">{source.name}</span>
              <span className="mod-sites-settings__meta">
                <a
                  href={source.homepage}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="settings-link"
                >
                  {source.homepage.replace(/^https?:\/\//, "")}
                </a>
                <span
                  className={`settings-source-badge${
                    source.hasCredential ? " is-ready" : " is-missing"
                  }`}
                >
                  {t(
                    source.hasCredential
                      ? "mods.source.keySavedBadge"
                      : "mods.source.statusNeedsKey",
                  )}
                </span>
              </span>
            </div>
            <div className="settings-input-group">
              <input
                type="password"
                className="settings-input"
                value={draft}
                onChange={(e) =>
                  setDrafts((d) => ({ ...d, [source.id]: e.target.value }))
                }
                autoComplete="off"
                placeholder={
                  source.hasCredential
                    ? "••••••••••••••••"
                    : t("mods.source.apiKeyPlaceholder")
                }
                aria-label={`${source.name} ${t("mods.source.apiKey")}`}
                disabled={isSaving}
              />
              <Button
                variant="primary"
                size="sm"
                isLoading={isSaving}
                disabled={!draft.trim()}
                aria-label={`${t("mods.source.save")} ${source.name}`}
                onClick={() => void handleSave(source.id, draft)}
              >
                {t("mods.source.save")}
              </Button>
              {source.hasCredential && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={isSaving}
                  aria-label={`${t("mods.source.clear")} ${source.name}`}
                  onClick={() => setPendingClear(source.id)}
                >
                  {t("mods.source.clear")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                isLoading={testing === source.id}
                disabled={testing !== null || isSaving}
                aria-label={`${t("mods.source.test")} ${source.name}`}
                onClick={() => void handleTest(source)}
              >
                {t("mods.source.test")}
              </Button>
            </div>
          </div>
        );
      })}

      {workshop && (
        <div className="mod-sites-settings__row">
          <div className="settings-label-row">
            <span className="settings-label">{workshop.name}</span>
          </div>
          <p className="settings-helper-text">
            {t("mods.source.steamWorkshopNote")}
          </p>
        </div>
      )}

      <ConfirmModal
        open={pendingClear !== null}
        title={t("mods.source.clearConfirmTitle")}
        message={t("mods.source.clearConfirmMessage", {
          name: pendingClearSource?.name ?? "",
        })}
        confirmLabel={t("mods.source.clear")}
        confirmVariant="danger"
        onConfirm={() => {
          const id = pendingClear;
          setPendingClear(null);
          if (id) void handleSave(id, "");
        }}
        onCancel={() => setPendingClear(null)}
      />
    </div>
    </>
  );
}
