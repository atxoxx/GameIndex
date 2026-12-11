import { memo, useId, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Rss,
} from "lucide-react";

import { Button } from "../../../components/ui/Button";
import { useLanguage } from "../../../context/LanguageContext";
import type { VrSourceSummary } from "../../../types/vrMod";
import { formatDate } from "../portFormat";
import "./VrSourceHealthPanel.css";

interface VrSourceHealthPanelProps {
  /** Per-source outcome recorded when the snapshot was generated. */
  sources: VrSourceSummary[];
  /** Epoch ms of the snapshot the panel is describing. */
  generatedAt: number;
  /** True while the catalogue asset is being refetched. */
  reloading: boolean;
  /** Refetch the prebuilt catalogue asset. */
  onReload: () => void;
}

/**
 * Per-source health for the VR mods snapshot.
 *
 * Unlike the Ports page there is **no per-source retry**: the VR catalogue is
 * built ahead of time by `scripts/build-vr-mods-catalog.mts` and shipped as a
 * static JSON asset, so the renderer never talks to vrportnews.com or
 * pcvrcentral.com. The rows below are a record of the last build, and the only
 * action that can change them is rebuilding/redeploying the asset — the panel
 * offers a single "Reload catalog" that refetches it.
 *
 * Collapsed by default so the grid stays the page's focus; the open state is
 * local, like the Ports health strip.
 */
function VrSourceHealthPanel({
  sources,
  generatedAt,
  reloading,
  onReload,
}: VrSourceHealthPanelProps) {
  const { t, language } = useLanguage();
  const bodyId = useId();
  const [open, setOpen] = useState(false);

  const healthy = sources.filter((source) => source.ok).length;
  const allHealthy = healthy === sources.length;
  const snapshot =
    Number.isFinite(generatedAt) && generatedAt > 0
      ? formatDate(new Date(generatedAt).toISOString(), language)
      : null;

  return (
    <section className="vrmods-health" aria-label={t("ports.vrMods.health.title")}>
      <button
        type="button"
        className="vrmods-health__head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="vrmods-health__heading">
          <Rss size={15} aria-hidden="true" />
          <span className="vrmods-health__title">{t("ports.vrMods.health.title")}</span>
          <span
            className={`vrmods-health__summary${allHealthy ? "" : " is-degraded"}`}
          >
            {t("ports.vrMods.health.summary", { ok: healthy, total: sources.length })}
          </span>
        </span>
        {open ? (
          <ChevronUp size={16} aria-hidden="true" />
        ) : (
          <ChevronDown size={16} aria-hidden="true" />
        )}
      </button>

      <div id={bodyId} hidden={!open}>
        <ul className="vrmods-health__list">
          {sources.map((source) => (
            <li
              key={source.id}
              className={`vrmods-health__row${source.ok ? "" : " is-failed"}`}
            >
              <div className="vrmods-health__row-head">
                <span className="vrmods-health__name">{source.name}</span>
                <span
                  className={`vrmods-health__badge${source.ok ? " is-ok" : " is-failed"}`}
                >
                  {source.ok ? (
                    <CheckCircle2 size={12} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={12} aria-hidden="true" />
                  )}
                  {source.ok ? t("ports.health.healthy") : t("ports.health.failed")}
                </span>
              </div>
              <div className="vrmods-health__meta">
                <span>{t("ports.health.count", { count: source.count })}</span>
              </div>
              {source.error ? (
                <p className="vrmods-health__error" role="alert">
                  {source.error}
                </p>
              ) : null}
            </li>
          ))}
        </ul>

        <footer className="vrmods-health__foot">
          <span className="vrmods-health__snapshot">
            {t("ports.vrMods.health.snapshot", { date: snapshot ?? "—" })}
          </span>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<RefreshCw size={13} />}
            isLoading={reloading}
            onClick={onReload}
          >
            {t("ports.vrMods.health.reload")}
          </Button>
        </footer>
      </div>
    </section>
  );
}

/** Memoised: the tab re-renders on every keystroke, the panel's inputs
 *  (snapshot sources/generatedAt, reloading flag, stable reload) rarely change. */
export default memo(VrSourceHealthPanel);
