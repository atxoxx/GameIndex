import { ShieldAlert } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type { AnticheatCheckResult, AnticheatProblemReason } from "../../types/game";

const REASON_KEYS: Record<AnticheatProblemReason, string> = {
  runtime_missing: "gameEdit.compatibility.anticheatWarningRuntimeMissing",
  anticheat_support_disabled: "gameEdit.compatibility.anticheatWarningSupportDisabled",
  non_proton_runner: "gameEdit.compatibility.anticheatWarningNonProton",
  known_blocked_title: "gameEdit.compatibility.anticheatWarningKnownBlocked",
};

/**
 * Warning chip(s) for the per-game anti-cheat compatibility check
 * (`detect_anticheat_problem`). Renders nothing unless the backend
 * returned `warning: true` — i.e. concrete local evidence (anti-cheat
 * markers next to the executable, or a known-blocked title) combined with
 * a missing runtime, disabled anti-cheat support, or a non-Proton runner.
 * Advisory only: it never blocks or alters a launch.
 */
export function AnticheatWarningChip({ info }: { info: AnticheatCheckResult | null }) {
  const { t } = useLanguage();

  if (!info?.warning || !Array.isArray(info.problems) || info.problems.length === 0) return null;

  return (
    <div className="anticheat-warning-chip-row" role="status">
      {info.problems.map((problem, index) => (
        <span
          key={`${problem.kind}-${problem.reason}-${index}`}
          className="edit-badge is-warning anticheat-warning-chip"
          title={problem.detail}
        >
          <ShieldAlert size={13} aria-hidden="true" />
          <span>
            {t(REASON_KEYS[problem.reason], { system: problem.system })}
          </span>
        </span>
      ))}
    </div>
  );
}

export default AnticheatWarningChip;
