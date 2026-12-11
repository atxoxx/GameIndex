import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw } from "lucide-react";

import { Badge, Button } from "../../../../components/ui";
import SettingsSection from "../../SettingsSection";
import { CompatibilityIcon } from "../../settingsIcons";

/**
 * Local mirrors of the main-process shapes in
 * `electron/main/features/compatibility/platform.ts` (`systemReadyCheck`),
 * mirroring how `LinuxSystemStatus` is duplicated between the two sides.
 */
interface VulkanIcdInfo {
  name: string;
  path: string;
  libraryPath: string | null;
  apiVersion: string | null;
}

interface SystemReadyCheckItem {
  id: string;
  label: string;
  ok: boolean;
  detail: string | null;
  hint: string | null;
}

interface LinuxSystemReadyReport {
  isLinux: boolean;
  osName: string;
  kernelVersion: string;
  kernelMajor: number | null;
  kernelMinor: number | null;
  displayServer: string;
  vulkanSupport: boolean;
  vulkanIcds: VulkanIcdInfo[];
  checks: SystemReadyCheckItem[];
}

const ROW_STYLE = {
  padding: "var(--space-sm)",
  background: "var(--color-surface-hover)",
  borderRadius: "var(--radius-sm)",
} as const;

/**
 * System-ready checklist for Linux/Proton gaming: one green/red row per
 * requirement, with a plain-language install hint on every red row. The
 * hints name packages only — nothing here installs or executes anything.
 * This panel is self-contained (it fetches on mount and on Re-check) so the
 * existing compatibility subtabs and their shared context stay untouched.
 */
export function SystemCheckPanel() {
  const [report, setReport] = useState<LinuxSystemReadyReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await invoke<LinuxSystemReadyReport>("get_compatibility_system_check");
      setReport(next);
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const readyCount = report?.checks.filter((check) => check.ok).length ?? 0;

  return (
    <div className="compat-panel" role="tabpanel">
      <SettingsSection
        id="compat-system-check"
        helpArticle="troubleshooting"
        icon={<CompatibilityIcon />}
        title="System-ready check"
        desc="Everything Proton and Wine need on Linux, at a glance. Red items name the package to install — GameIndex never installs system packages for you."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={14} />
            Re-check
          </Button>
        }
      >
        {loading && !report && (
          <p className="settings-helper-lead">Checking your system…</p>
        )}
        {error && (
          <p className="settings-helper-lead">
            Could not run the system check: {error}
          </p>
        )}
        {report && !report.isLinux && (
          <p className="settings-helper-lead">
            This checklist only applies on Linux — Windows runs games natively, so
            Wine/Proton tooling ({report.osName || "this system"}) does not apply here.
          </p>
        )}
        {report?.isLinux && (
          <>
            <p className="settings-helper-lead" style={{ marginBottom: "var(--space-md)" }}>
              {readyCount} of {report.checks.length} ready ({report.kernelVersion}
              {report.displayServer ? ` · ${report.displayServer}` : ""})
            </p>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))",
                gap: "var(--space-md)",
              }}
            >
              {report.checks.map((check) => (
                <div key={check.id} style={ROW_STYLE}>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      gap: "var(--space-sm)",
                    }}
                  >
                    <strong style={{ minWidth: 0, overflowWrap: "anywhere" }}>{check.label}</strong>
                    <Badge variant={check.ok ? "success" : "danger"} style={{ flexShrink: 0 }}>
                      {check.ok ? "Ready" : "Missing"}
                    </Badge>
                  </div>
                  {check.detail && (
                    <p className="settings-helper-lead" style={{ marginTop: "var(--space-xs)" }}>
                      {check.detail}
                    </p>
                  )}
                  {!check.ok && check.hint && (
                    <p className="settings-helper-lead" style={{ marginTop: "var(--space-xs)" }}>
                      {check.hint}
                    </p>
                  )}
                </div>
              ))}
            </div>

            {report.vulkanIcds.length > 0 && (
              <div className="settings-behavior-card" style={{ marginTop: "var(--space-md)" }}>
                <div className="settings-control">
                  <label className="settings-label">Vulkan drivers found</label>
                  <div style={{ marginTop: "var(--space-xs)" }}>
                    {report.vulkanIcds.map((icd) => (
                      <p key={icd.path} className="settings-helper-lead">
                        <strong>{icd.name}</strong>
                        {icd.apiVersion ? ` · Vulkan ${icd.apiVersion}` : ""}
                        {icd.libraryPath ? (
                          <span style={{ display: "block", wordBreak: "break-all" }}>
                            {icd.libraryPath}
                          </span>
                        ) : null}
                      </p>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </SettingsSection>
    </div>
  );
}
