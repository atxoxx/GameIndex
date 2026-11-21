import { RotateCw, ServerOff, WifiOff } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import {
  shouldShowHealthBanner,
  useServiceHealth,
} from "../context/ServiceHealthContext";

/**
 * App-wide health banner, rendered in the shell grid row between the top nav
 * and the page content. Offline wins the message (it also explains why a
 * backend probe would fail), and a retry is always offered so a transient
 * outage clears without restarting the app.
 *
 * Renders nothing while healthy or during the first, silent probe.
 */
export default function AppHealthBanner() {
  const { t } = useLanguage();
  const health = useServiceHealth();

  if (!shouldShowHealthBanner(health)) return null;

  const offline = !health.online;
  const checking = health.backend === "checking";
  const Icon = offline ? WifiOff : ServerOff;
  const message = offline
    ? t("serviceHealth.offline")
    : t("serviceHealth.backendUnavailable");

  return (
    <div className="app-health-slot">
      <div
        className="app-health-banner"
        data-state={offline ? "offline" : "backend-down"}
        role={offline ? "status" : "alert"}
        aria-live={offline ? "polite" : "assertive"}
        aria-busy={checking}
      >
        <Icon className="app-health-banner__icon" aria-hidden="true" />
        <span className="app-health-banner__message">{message}</span>
        <button
          type="button"
          className="app-health-banner__retry"
          onClick={() => void health.checkNow()}
          disabled={checking}
        >
          <RotateCw
            className={`app-health-banner__retry-icon${checking ? " is-spinning" : ""}`}
            aria-hidden="true"
          />
          {checking ? t("serviceHealth.checking") : t("serviceHealth.retry")}
        </button>
      </div>
    </div>
  );
}
