import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, Download, Loader2, Play, RefreshCw, Square } from "lucide-react";

import { useLanguage } from "../../../../context/LanguageContext";
import { useOptionalGames } from "../../../../context/GameContext";
import { gameDisplayName } from "../../../../types/game";
import { useToast } from "../../../../context/ToastContext";
import { Button, Badge } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import SettingsToggleCard from "../../SettingsToggleCard";
import { CompatibilityIcon } from "../../settingsIcons";
import { QUICK_WINETRICKS_PACKAGES } from "../types";
import { useCompatibility } from "../CompatibilityContext";

/** Mirror of the main-process snapshot streamed as `winetricks-progress`. */
interface WinetricksRunSnapshot {
  runId: string;
  prefixPath: string;
  binary: string;
  verbs: string[];
  status: "running" | "completed" | "failed" | "cancelled";
  currentVerb: string | null;
  currentIndex: number;
  completedVerbs: number;
  failedVerbs: number;
  totalVerbs: number;
  percent: number;
  output: string;
  outputTruncated: boolean;
  error: string | null;
  results: Array<{ verb: string; status: string; exitCode: number | null }>;
  startedAt: number;
  finishedAt: number | null;
}

/** Mirror of the main-process result of `check_steam_launch_options_mismatch`. */
interface SteamLaunchMismatchResult {
  gameId: string;
  steamAppId: number | null;
  hasSteamLaunchOptions: boolean;
  steamLaunchOptions: string;
  forcedCompatTool: string | null;
  gameIndexRunner: string | null;
  warnings: Array<{
    code: string;
    variable: string | null;
    setting: string | null;
    steamValue: string | null;
    gameIndexValue: string | null;
    message: string;
  }>;
}

/**
 * Steam launch-options conflicts: pick a Steam game and the main process
 * compares Steam's stored launch options / forced compat tool against
 * GameIndex's effective settings for that game. Read-only — the warnings
 * list renders only when conflicts exist.
 */
function SteamLaunchMismatchCard() {
  const { t } = useLanguage();
  const { settings } = useCompatibility();
  const gamesContext = useOptionalGames();
  const [selectedGameId, setSelectedGameId] = useState("");
  const [result, setResult] = useState<SteamLaunchMismatchResult | null>(null);
  const [checking, setChecking] = useState(false);

  const steamGames = useMemo(() => {
    const games = gamesContext?.games ?? [];
    return games
      .filter(
        (game) =>
          game.platform === "Steam" ||
          (typeof game.steamAppId === "number" && game.steamAppId > 0) ||
          /^steam[-:]\d+$/i.test(game.id) ||
          /^steam:\/\/(run|launch|rungameid)\/\d+/i.test(game.path ?? ""),
      )
      .slice()
      .sort((a, b) => gameDisplayName(a).localeCompare(gameDisplayName(b)));
  }, [gamesContext?.games]);

  // Default the picker to the first Steam game, like the prefix picker;
  // also recover if the selected game leaves the Steam filter.
  useEffect(() => {
    if (steamGames.length === 0) return;
    if (selectedGameId && steamGames.some((game) => game.id === selectedGameId)) return;
    setSelectedGameId(steamGames[0].id);
  }, [selectedGameId, steamGames]);

  useEffect(() => {
    if (!selectedGameId) {
      setResult(null);
      return;
    }
    let cancelled = false;
    setChecking(true);
    invoke<SteamLaunchMismatchResult>("check_steam_launch_options_mismatch", {
      gameId: selectedGameId,
    })
      .then((next) => {
        if (!cancelled) setResult(next);
      })
      .catch(() => {
        if (!cancelled) setResult(null);
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedGameId, settings]);

  if (steamGames.length === 0) return null;

  const warnings = result?.warnings ?? [];

  return (
    <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
      <div className="settings-control">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "var(--space-sm)",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <label className="settings-label" style={{ margin: 0 }}>
            {t("compatibility.steamLaunchMismatchTitle")}
          </label>
          {checking && (
            <span
              aria-live="polite"
              style={{ fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}
            >
              <Loader2 size={14} className="runner-spin" />{" "}
              {t("compatibility.steamLaunchMismatchChecking")}
            </span>
          )}
        </div>
        <p className="settings-helper-lead">{t("compatibility.steamLaunchMismatchDesc")}</p>

        <label className="settings-label" style={{ marginTop: "var(--space-md)" }}>
          {t("compatibility.steamLaunchMismatchGame")}
        </label>
        <select
          className="settings-select"
          style={{ width: "100%" }}
          value={selectedGameId}
          onChange={(e) => setSelectedGameId(e.target.value)}
        >
          {steamGames.map((game) => (
            <option key={game.id} value={game.id}>
              {gameDisplayName(game)}
            </option>
          ))}
        </select>

        {warnings.length > 0 && (
          <>
            <div style={{ marginTop: "var(--space-md)" }}>
              <Badge variant="warning">
                {t("compatibility.steamLaunchMismatchWarnings")}: {warnings.length}
              </Badge>
            </div>
            <ul
              style={{
                margin: "var(--space-sm) 0 0",
                padding: 0,
                listStyle: "none",
                display: "flex",
                flexDirection: "column",
                gap: "var(--space-sm)",
              }}
            >
              {warnings.map((warning, index) => (
                <li
                  key={`${warning.code}-${warning.variable ?? ""}-${index}`}
                  role="alert"
                  style={{
                    display: "flex",
                    gap: "var(--space-sm)",
                    alignItems: "flex-start",
                    fontSize: "var(--text-sm)",
                  }}
                >
                  <AlertTriangle
                    size={16}
                    style={{ flexShrink: 0, marginTop: 2, color: "var(--color-warning, var(--color-text-muted))" }}
                  />
                  <span>{warning.message}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Winetricks checklist: pick a prefix, tick common verbs, press Run.
 * Nothing runs until the click — the main process spawns
 * `winetricks -q <verb>` per ticked verb and streams captured output back
 * as `winetricks-progress` events.
 */
function WinetricksChecklistCard() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { settings, updateSettings, systemStatus, prefixes, fetchPrefixes } = useCompatibility();

  const [selectedPrefixPath, setSelectedPrefixPath] = useState("");
  const [selectedVerbs, setSelectedVerbs] = useState<string[]>([]);
  const [run, setRun] = useState<WinetricksRunSnapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pathDraft, setPathDraft] = useState(settings.winetricksPath ?? "");
  const outputRef = useRef<HTMLPreElement | null>(null);

  const running = run?.status === "running";
  const winetricksDetected = Boolean(
    systemStatus?.winetricksAvailable || settings.winetricksPath?.trim(),
  );

  // The prefix list is normally fetched for the Prefixes subtab; load it here
  // too and recover the latest run snapshot in case this tab was remounted.
  useEffect(() => {
    void fetchPrefixes();
    invoke<WinetricksRunSnapshot | null>("get_winetricks_status", {})
      .then((snapshot) => {
        if (snapshot) setRun(snapshot);
      })
      .catch(() => {
        /* no run yet — the backend answers null, this is only for safety */
      });
  }, [fetchPrefixes]);

  useEffect(() => {
    const unlistenPromise = listen<WinetricksRunSnapshot>("winetricks-progress", (event) => {
      const snapshot = event.payload;
      setRun(snapshot);
      if (snapshot.status === "completed") {
        showToast(
          t("compatibility.winetricksDone", {
            done: snapshot.completedVerbs,
            total: snapshot.totalVerbs,
          }),
          "success",
        );
        void fetchPrefixes();
      } else if (snapshot.status === "failed") {
        showToast(
          t("compatibility.winetricksFailed", { error: snapshot.error || snapshot.prefixPath }),
          "error",
        );
        void fetchPrefixes();
      } else if (snapshot.status === "cancelled") {
        showToast(t("compatibility.winetricksCancelled"), "info");
      }
    });
    return () => {
      unlistenPromise.then((fn) => fn()).catch(() => {});
    };
  }, [fetchPrefixes, showToast, t]);

  // Default the picker to the shared default prefix, else the first prefix.
  useEffect(() => {
    if (prefixes.length === 0) return;
    if (prefixes.some((p) => p.path === selectedPrefixPath)) return;
    const fallback = prefixes.find((p) => p.path === settings.defaultPrefix) ?? prefixes[0];
    setSelectedPrefixPath(fallback.path);
  }, [prefixes, selectedPrefixPath, settings.defaultPrefix]);

  useEffect(() => {
    setPathDraft(settings.winetricksPath ?? "");
  }, [settings.winetricksPath]);

  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [run?.output]);

  const toggleVerb = (verb: string, checked: boolean) => {
    setSelectedVerbs((prev) =>
      checked ? [...prev, verb] : prev.filter((entry) => entry !== verb),
    );
  };

  const commitWinetricksPath = () => {
    const next = pathDraft.trim() || null;
    if (next === (settings.winetricksPath ?? null)) return;
    updateSettings((prev) => ({ ...prev, winetricksPath: next }));
  };

  const handleRun = async () => {
    const verbs = QUICK_WINETRICKS_PACKAGES.map((pkg) => pkg.verb).filter((verb) =>
      selectedVerbs.includes(verb),
    );
    if (!selectedPrefixPath || verbs.length === 0) return;
    setNotice(null);
    try {
      const started = await invoke<WinetricksRunSnapshot>("run_winetricks_verbs", {
        prefixPath: selectedPrefixPath,
        verbs,
      });
      setRun(started);
    } catch (err) {
      const message = String(err);
      setNotice(message);
      showToast(message, "error");
    }
  };

  const handleCancel = async () => {
    try {
      await invoke("cancel_winetricks_verbs", { runId: run?.runId ?? null });
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const handleClearOutput = () => {
    if (running) return;
    setRun(null);
    setNotice(null);
  };

  return (
    <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
      <div className="settings-control">
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "var(--space-sm)",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <label className="settings-label" style={{ margin: 0 }}>
            {t("compatibility.winetricksChecklistTitle")}
          </label>
          <Badge variant={winetricksDetected ? "success" : "default"}>
            Winetricks:{" "}
            {winetricksDetected ? t("compatibility.available") : t("compatibility.notDetected")}
          </Badge>
        </div>
        <p className="settings-helper-lead">{t("compatibility.winetricksChecklistDesc")}</p>

        {!winetricksDetected && (
          <p className="settings-helper-lead" role="alert" style={{ marginTop: "var(--space-xs)" }}>
            {t("compatibility.winetricksNotFound")}
          </p>
        )}

        {/* Prefix picker */}
        <label className="settings-label" style={{ marginTop: "var(--space-md)" }}>
          {t("compatibility.winetricksPrefix")}
        </label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-sm)", alignItems: "center" }}>
          <select
            className="settings-select"
            style={{ flex: 1, minWidth: 0 }}
            value={selectedPrefixPath}
            disabled={running || prefixes.length === 0}
            onChange={(e) => setSelectedPrefixPath(e.target.value)}
          >
            {prefixes.length === 0 && (
              <option value="">{t("compatibility.noPrefixesDetected")}</option>
            )}
            {prefixes.map((p) => (
              <option key={p.id} value={p.path}>
                {p.name} — {p.path}
              </option>
            ))}
          </select>
          <Button size="sm" variant="ghost" onClick={() => void fetchPrefixes()} disabled={running}>
            <RefreshCw size={14} /> {t("compatibility.refreshPrefixes")}
          </Button>
        </div>
        {prefixes.length === 0 && (
          <p className="settings-helper-lead">{t("compatibility.createFirstPrefix")}</p>
        )}

        {/* Verb checklist */}
        <div className="quick-verbs-list" style={{ marginTop: "var(--space-md)" }}>
          {QUICK_WINETRICKS_PACKAGES.map((pkg) => (
            <label
              key={pkg.verb}
              className="quick-verb-item"
              style={{ cursor: running ? "not-allowed" : "pointer", gap: "var(--space-sm)" }}
            >
              <span className="quick-verb-info">
                <span className="quick-verb-code">{pkg.verb}</span>
                <span className="quick-verb-name">
                  {pkg.name} — {t(pkg.descKey)}
                </span>
              </span>
              <input
                type="checkbox"
                checked={selectedVerbs.includes(pkg.verb)}
                disabled={running}
                onChange={(e) => toggleVerb(pkg.verb, e.target.checked)}
              />
            </label>
          ))}
        </div>

        {/* Winetricks binary path (existing `winetricksPath` setting) */}
        <label className="settings-label" style={{ marginTop: "var(--space-md)" }}>
          {t("compatibility.winetricksPath")}
        </label>
        <input
          type="text"
          className="settings-input"
          style={{ width: "100%" }}
          placeholder={t("compatibility.winetricksPathPlaceholder")}
          value={pathDraft}
          disabled={running}
          onChange={(e) => setPathDraft(e.target.value)}
          onBlur={commitWinetricksPath}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitWinetricksPath();
          }}
        />
        <p className="settings-helper-lead">{t("compatibility.winetricksPathDesc")}</p>

        {/* Actions */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "var(--space-sm)",
            marginTop: "var(--space-md)",
            alignItems: "center",
          }}
        >
          <Button
            size="sm"
            variant="primary"
            onClick={handleRun}
            disabled={running || !selectedPrefixPath || selectedVerbs.length === 0}
          >
            {running ? <Loader2 size={14} className="runner-spin" /> : <Play size={14} />}
            {running ? t("compatibility.winetricksRunning") : t("compatibility.winetricksRun")}
            {!running && selectedVerbs.length > 0 ? ` (${selectedVerbs.length})` : ""}
          </Button>
          {running && (
            <Button size="sm" variant="secondary" onClick={handleCancel}>
              <Square size={13} /> {t("compatibility.winetricksCancelRun")}
            </Button>
          )}
          {running && run?.currentVerb && (
            <span aria-live="polite" style={{ fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
              {t("compatibility.winetricksProgress", {
                verb: run.currentVerb,
                done: run.completedVerbs + run.failedVerbs,
                total: run.totalVerbs,
              })}
              {` · ${run.percent}%`}
            </span>
          )}
          {!running && selectedVerbs.length === 0 && (
            <span style={{ fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
              {t("compatibility.winetricksNoVerbs")}
            </span>
          )}
        </div>

        {notice && (
          <p
            className="settings-helper-lead"
            role="alert"
            style={{ marginTop: "var(--space-sm)", color: "var(--color-danger, var(--color-text-muted))" }}
          >
            {notice}
          </p>
        )}

        {/* Captured output */}
        {run && (run.output || running) && (
          <div style={{ marginTop: "var(--space-md)" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "var(--space-sm)",
              }}
            >
              <label className="settings-label" style={{ margin: 0 }}>
                {t("compatibility.winetricksOutput")}
              </label>
              <Button size="sm" variant="ghost" onClick={handleClearOutput} disabled={running}>
                {t("compatibility.winetricksClearOutput")}
              </Button>
            </div>
            <pre
              ref={outputRef}
              style={{
                margin: "var(--space-xs) 0 0",
                maxHeight: 260,
                overflow: "auto",
                padding: "var(--space-sm)",
                background: "var(--color-bg-tertiary)",
                border: "1px solid var(--color-border)",
                borderRadius: "var(--radius-sm)",
                fontFamily: "var(--font-mono, monospace)",
                fontSize: "var(--text-xs)",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {run.output}
            </pre>
            {run.outputTruncated && (
              <p className="settings-helper-lead">{t("compatibility.winetricksOutputTruncated")}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function ToolsSubtab() {
  const { t } = useLanguage();
  const {
    settings,
    systemStatus,
    installingRuntimes,
    updateSettings,
    handleInstallRuntimes,
  } = useCompatibility();

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-tools"
        helpArticle="compatibility"
        icon={<CompatibilityIcon />}
        title={t("settings.compatibility.sectionTools")}
        desc={t("settings.compatibility.sectionToolsDesc")}
      >
        <div className="settings-launcher-grid">
          <SettingsToggleCard
            title={t("compatibility.enableMangoHud")}
            desc={t("compatibility.enableMangoHudDesc")}
            checked={settings.enableMangoHud}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableMangoHud: v }))}
          />

          {settings.enableMangoHud && (
            <SettingsToggleCard
              title={t("compatibility.mangohudHidden")}
              desc={t("compatibility.mangohudHiddenDesc")}
              checked={settings.mangohudHidden}
              onChange={(v) => updateSettings((prev) => ({ ...prev, mangohudHidden: v }))}
            />
          )}

          <SettingsToggleCard
            title={t("compatibility.enableUmuLauncher")}
            desc={t("compatibility.enableUmuLauncherDesc")}
            checked={settings.enableUmuLauncher}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableUmuLauncher: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableControllerSupport")}
            desc={t("compatibility.enableControllerSupportDesc")}
            checked={settings.enableControllerSupport}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableControllerSupport: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableAnticheatSupport")}
            desc={t("compatibility.enableAnticheatSupportDesc")}
            checked={settings.enableAnticheatSupport}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableAnticheatSupport: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.enableGameMode")}
            desc={t("compatibility.enableGameModeDesc")}
            checked={settings.enableGameMode}
            onChange={(v) => updateSettings((prev) => ({ ...prev, enableGameMode: v }))}
          />

          <SettingsToggleCard
            title={t("compatibility.primeRenderOffload")}
            desc={t("compatibility.primeRenderOffloadDesc")}
            checked={settings.primeRenderOffload}
            onChange={(v) => updateSettings((prev) => ({ ...prev, primeRenderOffload: v }))}
          />
        </div>

        {settings.enableAnticheatSupport && (
          <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
            <div className="settings-control">
              <label className="settings-label">{t("compatibility.anticheatRuntimes")}</label>
              <p className="settings-helper-lead">{t("compatibility.anticheatRuntimesDesc")}</p>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: "var(--space-sm)",
                  marginTop: "var(--space-sm)",
                  alignItems: "center",
                }}
              >
                <Badge variant={systemStatus?.eacRuntimeAvailable ? "success" : "default"}>
                  {t("compatibility.eacRuntime")}: {systemStatus?.eacRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
                <Badge variant={systemStatus?.battleyeRuntimeAvailable ? "success" : "default"}>
                  {t("compatibility.battleyeRuntime")}: {systemStatus?.battleyeRuntimeAvailable ? t("compatibility.available") : t("compatibility.notDetected")}
                </Badge>
                {systemStatus && !(systemStatus.eacRuntimeAvailable && systemStatus.battleyeRuntimeAvailable) && (
                  <Badge variant="warning">{t("compatibility.anticheatRuntimeMissingWarning")}</Badge>
                )}
                {!(systemStatus?.eacRuntimeAvailable && systemStatus?.battleyeRuntimeAvailable) && (
                  <Button size="sm" onClick={handleInstallRuntimes} disabled={installingRuntimes}>
                    {installingRuntimes ? (
                      <>
                        <Loader2 size={14} className="runner-spin" />
                        {t("compatibility.installingRuntimes")}
                      </>
                    ) : (
                      <>
                        <Download size={14} />
                        {t("compatibility.installRuntimes")}
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        <SteamLaunchMismatchCard />

        <WinetricksChecklistCard />
      </SettingsSection>
    </div>
  );
}
