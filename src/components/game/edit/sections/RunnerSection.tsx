import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderOpen, Settings2, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "../../../ui";
import { Field, FieldGrid, SectionHeader, SettingCard, ToggleCard } from "../EditFields";
import { GlobalSettingHint, TriStateCard } from "../CompatibilityShared";
import { useEditGame } from "../EditGameContext";
import { AnticheatWarningChip } from "../../AnticheatWarningChip";

/** Mirror of the backend `get_recommended_runner` result (recommend.ts). */
interface RunnerRecommendationResult {
  runner: { path: string; name: string } | null;
  reasonCode: string;
  reason: string;
  confidence: "strong" | "weak" | "none";
}

const RECOMMENDATION_REASON_KEYS: Record<string, string> = {
  windows_proton: "compatibility.recommendedReason.windowsProton",
  windows_ge_fallback: "compatibility.recommendedReason.windowsGeFallback",
  windows_wine_only: "compatibility.recommendedReason.windowsWineOnly",
  anti_cheat_ge: "compatibility.recommendedReason.antiCheatGe",
  anti_cheat_proton: "compatibility.recommendedReason.antiCheatProton",
  anti_cheat_wine_only: "compatibility.recommendedReason.antiCheatWineOnly",
  native_no_runner: "compatibility.recommendedReason.nativeNoRunner",
  unknown_game_type: "compatibility.recommendedReason.unknownGameType",
  no_runners: "compatibility.recommendedReason.noRunners",
};

export function RunnerSection() {
  const {
    t,
    game,
    globalCompatSettings,
    availableRunners,
    availablePrefixes,
    runnerSelectValue,
    compatCustomRunner,
    setCompatCustomRunner,
    setCompatRunnerType,
    handlePickRunner,
    compatPrefixOverride,
    defaultPrefixPath,
    defaultPrefixDisplay,
    hasUnknownPrefix,
    setCompatPrefix,
    handlePickPrefix,
    compatArch,
    setCompatArch,
    compatWorkingDir,
    setCompatWorkingDir,
    compatOnlineFix,
    setCompatOnlineFix,
    compatAnticheat,
    onlineFixInfo,
    anticheatInfo,
    handlePickWorkingDir,
    compatWayland,
    setCompatWayland,
    compatWow64,
    setCompatWow64,
    compatLargeAddress,
    setCompatLargeAddress,
    compatAudioDriver,
    setCompatAudioDriver,
    compatWineDebug,
    setCompatWineDebug,
    globalRunnerLabel,
    globalAudioDriverLabel,
    globalWineDebugLabel,
    dirtyBySection,
    resetSection,
  } = useEditGame();

  // Local per-game suggestion (backend heuristic, no network). Asking again
  // only when the installed runners / game / anti-cheat draft change keeps
  // this cheap; the already-scanned runner list is passed through so the
  // backend does not re-scan (and re-measure) runner folders.
  const [recommendation, setRecommendation] =
    useState<RunnerRecommendationResult | null>(null);
  const runnerPathsSignature = useMemo(
    () => availableRunners.map((runner) => runner.path).join("|"),
    [availableRunners],
  );
  useEffect(() => {
    if (availableRunners.length === 0) {
      setRecommendation(null);
      return;
    }
    let cancelled = false;
    invoke<RunnerRecommendationResult>("get_recommended_runner", {
      gameId: game.id,
      exePath: game.path,
      // Tri-state draft: only an explicit on/off overrides the stored
      // profile / marker detection the backend derives from `gameId`.
      hasAntiCheat: compatAnticheat === null ? undefined : compatAnticheat,
      runners: availableRunners,
    })
      .then((result) => {
        if (!cancelled) setRecommendation(result ?? null);
      })
      .catch(() => {
        if (!cancelled) setRecommendation(null);
      });
    return () => {
      cancelled = true;
    };
    // Re-ask only when the installed set, game or anti-cheat draft changes.
  }, [runnerPathsSignature, availableRunners, game.id, game.path, compatAnticheat]);
  const recommendedReasonKey = recommendation
    ? RECOMMENDATION_REASON_KEYS[recommendation.reasonCode]
    : undefined;
  const recommendedReason = recommendation
    ? (recommendedReasonKey ? t(recommendedReasonKey) : "") || recommendation.reason
    : "";
  const suggestedRunnerPath = recommendation?.runner?.path ?? null;
  const suggestionAlreadySelected =
    Boolean(suggestedRunnerPath) && suggestedRunnerPath === compatCustomRunner.trim();

  return (
    <section className="edit-section" aria-labelledby="edit-section-runner">
      <SectionHeader
        id="edit-section-runner"
        title={t("edit.section.runner")}
        description={t("edit.section.runnerDesc")}
        changed={dirtyBySection.runner}
        onReset={() => resetSection("runner")}
      />

      <SettingCard
        id="compat-runner"
        icon={<Settings2 size={17} aria-hidden="true" />}
        title={t("gameEdit.compatibility.runnerSelection")}
        description={t("gameEdit.compatibility.runnerSelectionDesc")}
        actions={<GlobalSettingHint value={globalCompatSettings ? globalRunnerLabel : undefined} />}
      >
        <Field>
          <select
            className="edit-input"
            value={runnerSelectValue}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "default") {
                setCompatRunnerType("default");
                setCompatCustomRunner("");
              } else if (value === "custom") {
                setCompatRunnerType("custom");
              } else {
                setCompatRunnerType("custom");
                setCompatCustomRunner(value);
              }
            }}
            aria-label={t("gameEdit.compatibility.runnerSelection")}
          >
            <option value="default">
              {t("gameEdit.compatibility.runnerGlobal")}
            </option>
            {availableRunners.map((runner) => (
              <option key={runner.id} value={runner.path}>
                {runner.name} ({runner.kind})
              </option>
            ))}
            <option value="custom">{t("gameEdit.compatibility.runnerCustom")}</option>
          </select>
        </Field>

        {runnerSelectValue !== "default" && (
          <div className="edit-inline-row">
            <input
              type="text"
              className="edit-input edit-input--mono"
              value={compatCustomRunner}
              onChange={(event) => setCompatCustomRunner(event.target.value)}
              placeholder={t("edit.placeholder.runnerPath")}
              aria-label={t("gameEdit.compatibility.runnerCustom")}
            />
            <Button variant="secondary" size="sm" onClick={handlePickRunner}>
              {t("edit.browse")}
            </Button>
          </div>
        )}

        {recommendation?.runner && recommendation.confidence !== "none" ? (
          <div className="edit-inline-row">
            <span className="settings-helper-lead">
              <Sparkles size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
              {t("gameEdit.compatibility.suggestedRunner")}:{" "}
              <strong>{recommendation.runner.name}</strong> — {recommendedReason}
            </span>
            <Button
              variant="secondary"
              size="sm"
              disabled={suggestionAlreadySelected}
              onClick={() => {
                if (!suggestedRunnerPath) return;
                // Existing per-game mechanism: the same draft setters the
                // runner dropdown uses. Nothing is persisted until the
                // dialog's normal Save writes the compatibility profile.
                setCompatRunnerType("custom");
                setCompatCustomRunner(suggestedRunnerPath);
              }}
            >
              {suggestionAlreadySelected
                ? t("gameEdit.compatibility.suggestionAlreadyApplied")
                : t("gameEdit.compatibility.applySuggestedRunner")}
            </Button>
          </div>
        ) : recommendation ? (
          <span className="settings-helper-lead">
            {t("gameEdit.compatibility.noStrongRecommendation")} — {recommendedReason}
          </span>
        ) : null}
      </SettingCard>

      <AnticheatWarningChip info={anticheatInfo} />

      <SettingCard
        id="compat-prefix"
        icon={<FolderOpen size={17} aria-hidden="true" />}
        title={t("gameEdit.compatibility.winePrefix")}
        description={t("gameEdit.compatibility.winePrefixDesc")}
      >
        <div className="edit-inline-row">
          <select
            className="edit-input"
            value={compatPrefixOverride}
            onChange={(event) => setCompatPrefix(event.target.value)}
            aria-label={t("gameEdit.compatibility.winePrefix")}
          >
            <option value="">
              {defaultPrefixPath
                ? t("gameEdit.compatibility.prefixGlobal", { path: defaultPrefixDisplay })
                : t("gameEdit.compatibility.prefixIsolated")}
            </option>
            {hasUnknownPrefix && (
              <option value={compatPrefixOverride}>
                {t("gameEdit.compatibility.prefixCustom", { path: compatPrefixOverride })}
              </option>
            )}
            {availablePrefixes.map((prefix) => (
              <option key={prefix.path} value={prefix.path}>
                {prefix.name} ({prefix.path})
              </option>
            ))}
          </select>
          <Button variant="secondary" size="sm" onClick={handlePickPrefix}>
            {t("edit.browse")}
          </Button>
        </div>
      </SettingCard>

      {(onlineFixInfo?.detected || compatOnlineFix) && (
        <ToggleCard
          id="compat-online-fix"
          icon={<ShieldCheck size={17} aria-hidden="true" />}
          title={t("gameEdit.compatibility.onlineFixTitle")}
          description={t("gameEdit.compatibility.onlineFixDesc")}
          checked={compatOnlineFix}
          onChange={setCompatOnlineFix}
          badge={
            <span className="edit-badge is-on">
              {t("gameEdit.compatibility.onlineFixBadge")}
            </span>
          }
        >
          <div className="edit-stack">
            <span className="settings-helper-lead">
              {t("gameEdit.compatibility.onlineFixDetected", {
                markers: (onlineFixInfo?.markers ?? []).join(", "),
              })}
            </span>
            <span className="settings-helper-lead">
              {onlineFixInfo?.appId
                ? t("gameEdit.compatibility.onlineFixAppId", {
                    id: onlineFixInfo.appId,
                  })
                : t("gameEdit.compatibility.onlineFixNoAppId")}
            </span>
          </div>
        </ToggleCard>
      )}

      <FieldGrid>
        <SettingCard
          title={t("gameEdit.compatibility.architecture")}
          description={t("gameEdit.compatibility.architectureDesc")}
        >
          <select
            className="edit-input"
            value={compatArch}
            onChange={(event) =>
              setCompatArch(event.target.value as "win64" | "win32")
            }
            aria-label={t("gameEdit.compatibility.architecture")}
          >
            <option value="win64">{t("edit.arch.win64")}</option>
            <option value="win32">{t("edit.arch.win32")}</option>
          </select>
        </SettingCard>

        <SettingCard
          id="compat-working-dir"
          title={t("gameEdit.compatibility.workingDir")}
          description={t("gameEdit.compatibility.workingDirDesc")}
        >
          <div className="edit-inline-row">
            <input
              type="text"
              className="edit-input edit-input--mono"
              value={compatWorkingDir}
              onChange={(event) => setCompatWorkingDir(event.target.value)}
              placeholder={t("edit.placeholder.workingDir")}
              aria-label={t("gameEdit.compatibility.workingDir")}
            />
            <Button variant="secondary" size="sm" onClick={handlePickWorkingDir}>
              {t("edit.browse")}
            </Button>
          </div>
        </SettingCard>
      </FieldGrid>

      <TriStateCard
        title={t("gameEdit.compatibility.waylandTitle")}
        desc={t("gameEdit.compatibility.waylandDesc")}
        value={compatWayland}
        onChange={setCompatWayland}
        globalValue={globalCompatSettings?.enableWayland}
      />
      <TriStateCard
        title={t("gameEdit.compatibility.wow64Title")}
        desc={t("gameEdit.compatibility.wow64Desc")}
        value={compatWow64}
        onChange={setCompatWow64}
        globalValue={globalCompatSettings?.enableWow64}
      />
      <TriStateCard
        title={t("gameEdit.compatibility.largeAddressTitle")}
        desc={t("gameEdit.compatibility.largeAddressDesc")}
        value={compatLargeAddress}
        onChange={setCompatLargeAddress}
        globalValue={globalCompatSettings?.enableLargeAddressAware}
      />

      <FieldGrid>
        <SettingCard
          title={t("gameEdit.compatibility.audioDriver")}
          description={t("gameEdit.compatibility.audioDriverDesc")}
          actions={
            <GlobalSettingHint
              value={globalCompatSettings ? globalAudioDriverLabel : undefined}
            />
          }
        >
          <select
            className="edit-input"
            value={compatAudioDriver}
            onChange={(event) => setCompatAudioDriver(event.target.value)}
            aria-label={t("gameEdit.compatibility.audioDriver")}
          >
            <option value="">{t("gameEdit.compatibility.audioDriverGlobal")}</option>
            <option value="auto">{t("edit.audio.auto")}</option>
            <option value="pulse">PulseAudio</option>
            <option value="alsa">ALSA</option>
            <option value="oss">OSS</option>
          </select>
        </SettingCard>

        <SettingCard
          title={t("gameEdit.compatibility.wineDebug")}
          description={t("gameEdit.compatibility.wineDebugDesc")}
          actions={
            <GlobalSettingHint
              value={globalCompatSettings ? globalWineDebugLabel : undefined}
            />
          }
        >
          <input
            type="text"
            className="edit-input edit-input--mono"
            value={compatWineDebug}
            onChange={(event) => setCompatWineDebug(event.target.value)}
            placeholder={t("edit.placeholder.wineDebug")}
            aria-label={t("gameEdit.compatibility.wineDebug")}
          />
        </SettingCard>
      </FieldGrid>
    </section>
  );
}
