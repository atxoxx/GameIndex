import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Loader2, RefreshCw } from "lucide-react";

import { useLanguage } from "../../../../context/LanguageContext";
import { useToast } from "../../../../context/ToastContext";
import { useGames } from "../../../../context/GameContext";
import { gameDisplayName } from "../../../../types/game";
import { Badge, Button } from "../../../../components/ui";
import { copyTextToClipboard } from "../../../../utils/clipboard";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";
import { useCompatibility } from "../CompatibilityContext";

/** Mirrors `CompatibilityLaunchPreview` in `electron/main/features/compatibility/launch.ts`, plus the handler's game fields. */
interface LaunchPreview {
  argv: string[];
  program: string;
  args: string[];
  envAssignments: Record<string, string>;
  runner: string;
  runnerPath: string;
  isProton: boolean;
  prefix: string;
  workingDir: string;
  useUmu: boolean;
  umuRun: string | null;
  onlineFix: boolean;
  usesGamescope: boolean;
  usesGameMode: boolean;
  usesMangoHud: boolean;
  mangoHudLogDir: string | null;
  commandLine: string;
  shellCommand: string;
  gameId: string;
  gameName: string;
  platform: string;
  usesCompatibility: boolean;
}

/**
 * "What will actually launch" preview for Settings → Compatibility.
 *
 * Picks a library game and asks the backend for the exact plan the
 * compatibility launcher would run, via the `preview_compatibility_launch`
 * command — which calls the same `buildCompatibilityLaunchPlan` builder a
 * real launch uses, with the game's stored executable, launch arguments and
 * per-game compatibility profile. Nothing here recomputes runner, prefix,
 * wrapper or environment logic; the returned `shellCommand` is displayed
 * verbatim and copied verbatim.
 *
 * The preview re-fetches (debounced) when the global compatibility settings
 * change, so toggles in the subtabs above are reflected after they save.
 */
export function LaunchPreviewPanel() {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { games } = useGames();
  const { settings } = useCompatibility();

  const [selectedGameId, setSelectedGameId] = useState("");
  const [preview, setPreview] = useState<LaunchPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Guards against a slow fetch resolving after the user picked another game
  // or changed a setting.
  const requestRef = useRef(0);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  // Games that can take the direct compatibility path: a stored executable
  // path and no emulator ROM plan (ROMs launch through their emulator).
  const candidates = useMemo(
    () =>
      games
        .filter((game) => game.path?.trim() && !game.emulatorId)
        .sort((a, b) => gameDisplayName(a).localeCompare(gameDisplayName(b))),
    [games],
  );

  const loadPreview = useCallback(async (gameId: string) => {
    const request = (requestRef.current += 1);
    setCopied(false);
    setLoading(true);
    setError(null);
    try {
      const result = await invoke<LaunchPreview>("preview_compatibility_launch", { gameId });
      if (requestRef.current !== request) return;
      setPreview(result);
    } catch (err) {
      if (requestRef.current !== request) return;
      setPreview(null);
      setError(String(err));
    } finally {
      if (requestRef.current === request) setLoading(false);
    }
  }, []);

  // Debounced so a burst of settings toggles (each saved asynchronously)
  // collapses into one preview build against the saved settings.
  useEffect(() => {
    if (!selectedGameId) {
      setPreview(null);
      setError(null);
      return;
    }
    const timer = setTimeout(() => {
      void loadPreview(selectedGameId);
    }, 350);
    return () => clearTimeout(timer);
  }, [selectedGameId, settings, loadPreview]);

  const handleCopy = async () => {
    if (!preview?.shellCommand) return;
    const ok = await copyTextToClipboard(preview.shellCommand);
    showToast(ok ? t("common.copied") : t("common.copyFailed"), ok ? "success" : "error");
    if (ok) {
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
    }
  };

  const envEntries = preview ? Object.entries(preview.envAssignments) : [];

  return (
    <SettingsSection
      id="compat-launch-preview"
      helpArticle="compatibility"
      icon={<CompatibilityIcon />}
      title="What will actually launch"
      desc="The exact command GameIndex will run for a game — runner, prefix, Gamescope/GameMode/MangoHud wrappers and environment — built by the same backend builder a real launch uses, including that game's compatibility profile overrides."
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => selectedGameId && void loadPreview(selectedGameId)}
          disabled={!selectedGameId || loading}
        >
          {loading ? <Loader2 size={14} className="runner-spin" /> : <RefreshCw size={14} />}
          {t("common.refresh")}
        </Button>
      }
    >
      <div className="settings-behavior-card">
        <div className="settings-control">
          <label className="settings-label" htmlFor="compat-launch-preview-game">
            Game
          </label>
          <p className="settings-helper-lead">
            Select a game to see the launch command its stored settings and compatibility profile
            produce. Nothing is launched from this preview.
          </p>

          <select
            id="compat-launch-preview-game"
            className="settings-select"
            style={{ width: "100%" }}
            value={selectedGameId}
            onChange={(e) => setSelectedGameId(e.target.value)}
          >
            <option value="">Select a game…</option>
            {candidates.map((game) => (
              <option key={game.id} value={game.id}>
                {gameDisplayName(game)}
              </option>
            ))}
          </select>

          {candidates.length === 0 && (
            <p className="settings-helper-lead" style={{ marginBottom: 0 }}>
              No games with a stored executable path yet — add a game to preview its launch
              command.
            </p>
          )}

          {loading && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-sm)",
                color: "var(--color-text-muted)",
                marginTop: "var(--space-md)",
              }}
            >
              <Loader2 size={16} className="runner-spin" />
              <span>Building launch preview…</span>
            </div>
          )}

          {!loading && error && (
            <div style={{ marginTop: "var(--space-md)" }}>
              <p style={{ color: "var(--color-text-muted)", marginTop: 0 }}>{error}</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => selectedGameId && void loadPreview(selectedGameId)}
              >
                {t("common.retry")}
              </Button>
            </div>
          )}

          {!loading && !error && preview && (
            <div style={{ marginTop: "var(--space-md)", display: "flex", flexDirection: "column", gap: "var(--space-md)" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-xs)" }}>
                <Badge variant="accent">{preview.isProton ? "Proton" : "Wine"}</Badge>
                {preview.useUmu && <Badge variant="success">UMU</Badge>}
                {preview.usesGamescope && <Badge variant="success">Gamescope</Badge>}
                {preview.usesGameMode && <Badge variant="success">GameMode</Badge>}
                {preview.usesMangoHud && <Badge variant="success">MangoHud</Badge>}
                {preview.onlineFix && <Badge variant="warning">Online-Fix</Badge>}
              </div>

              {!preview.usesCompatibility && (
                <p className="settings-helper-lead" style={{ margin: 0 }}>
                  This game does not launch through Wine/Proton with its current settings (for
                  example a native executable, or compatibility disabled in its profile), so a
                  real launch would spawn it directly. The command below is the compatibility
                  command that would run if it did.
                </p>
              )}
              {preview.platform === "Steam" && preview.usesCompatibility && (
                <p className="settings-helper-lead" style={{ margin: 0 }}>
                  Steam games normally launch through the Steam client (with these settings
                  persisted as Steam launch options); this shows the direct Wine/Proton command
                  for comparison.
                </p>
              )}

              <div className="compat-item-list">
                <div className="compat-item-row">
                  <span>Runner</span>
                  <code className="compat-item-code">{preview.runner}</code>
                </div>
                <div className="compat-item-row">
                  <span>Prefix (WINEPREFIX)</span>
                  <code className="compat-item-code">{preview.prefix}</code>
                </div>
                <div className="compat-item-row">
                  <span>Working directory</span>
                  <code className="compat-item-code">{preview.workingDir}</code>
                </div>
              </div>

              <div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "var(--space-sm)",
                    marginBottom: "var(--space-sm)",
                  }}
                >
                  <span className="settings-label" style={{ margin: 0 }}>
                    Launch command
                  </span>
                  <span style={{ flex: 1 }} />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleCopy()}
                    disabled={!preview.shellCommand}
                  >
                    <Copy size={14} />
                    {copied ? t("common.copied") : t("common.copy")}
                  </Button>
                </div>
                <pre
                  style={{
                    margin: 0,
                    maxHeight: 320,
                    overflow: "auto",
                    padding: "var(--space-sm)",
                    borderRadius: "var(--radius-sm)",
                    border: "1px solid var(--color-border)",
                    background: "var(--color-surface-hover)",
                    fontFamily: "var(--font-mono, monospace)",
                    fontSize: "var(--text-xs)",
                    lineHeight: 1.5,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                  }}
                >
                  {preview.shellCommand}
                </pre>
              </div>

              <div>
                <span className="settings-label">Environment assignments</span>
                {envEntries.length === 0 ? (
                  <p className="settings-helper-lead" style={{ marginBottom: 0 }}>
                    No environment variables are changed by the launcher.
                  </p>
                ) : (
                  <div className="compat-item-list">
                    {envEntries.map(([key, value]) => (
                      <div key={key} className="compat-item-row">
                        <code className="compat-item-code">{key}</code>
                        <span style={{ wordBreak: "break-all" }}>{value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}
