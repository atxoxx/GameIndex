import { useMemo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { GameMod, ModConflict } from "../../types/mods";
import { buildModOrderIndex } from "./modOrder";

interface ModConflictVisualizerProps {
  selectedMod: GameMod;
  conflicts: ModConflict[];
  mods: GameMod[];
}

export default function ModConflictVisualizer({
  selectedMod,
  conflicts,
  mods,
}: ModConflictVisualizerProps) {
  const { t } = useLanguage();
  const modMap = useMemo(() => new Map(mods.map((m) => [m.id, m])), [mods]);
  const orderByModId = useMemo(() => buildModOrderIndex(mods), [mods]);
  const currentOrder = orderByModId.get(selectedMod.id) ?? -1;

  if (conflicts.length === 0) {
    return <p className="mods-nexus-hint">{t("mods.noConflicts")}</p>;
  }

  return (
    <div className="mods-conflict-container">
      <div className="mods-conflict-precedence-banner">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="16" x2="12" y2="12" />
          <line x1="12" y1="8" x2="12.01" y2="8" />
        </svg>
        <span>{t("mods.precedenceNotice")}</span>
      </div>

      <div className="mods-conflict-panel">
        <ul className="mods-conflict-list">
          {conflicts.slice(0, 50).map((c) => {
            // Find highest order index among all conflicting mods
            const conflictingMods = c.modIds
              .map((id) => modMap.get(id))
              .filter((m): m is GameMod => m !== undefined);

            const highestOrderMod = conflictingMods.reduce((highest, curr) => {
              const order = orderByModId.get(curr.id) ?? -1;
              const highestIdx = orderByModId.get(highest.id) ?? -1;
              return order > highestIdx ? curr : highest;
            }, selectedMod);

            const isWinner = c.winnerModId
              ? c.winnerModId === selectedMod.id
              : highestOrderMod.id === selectedMod.id;
            const highestOrder = (orderByModId.get(highestOrderMod.id) ?? -1) + 1;

            return (
              <li key={c.relativePath} className="mods-conflict-item">
                <div className="mods-conflict-file-row">
                  <code>{c.relativePath}</code>
                  <span
                    className={`mods-conflict-status-pill ${
                      isWinner ? "winner" : "loser"
                    }`}
                  >
                    {isWinner
                      ? t("mods.precedenceWinner", { order: String(currentOrder + 1) })
                      : t("mods.precedenceLoser", { order: String(highestOrder) })}
                  </span>
                </div>
                <div className="mods-conflict-mods-row">
                  <span className="mods-conflict-label">{t("mods.filter.conflicts")}:</span>
                  {c.winnerModId && (
                    <span className="mods-conflict-mod-chip winner">
                      {t("mods.conflictWinner", { name: modMap.get(c.winnerModId)?.name ?? "" })}
                    </span>
                  )}
                  {conflictingMods
                    .filter((m) => m.id !== selectedMod.id)
                    .map((m) => {
                      const order = (orderByModId.get(m.id) ?? -1) + 1;
                      return (
                        <span key={m.id} className="mods-conflict-mod-chip">
                          #{order} {m.name}
                        </span>
                      );
                    })}
                </div>
              </li>
            );
          })}
        </ul>
        {conflicts.length > 50 && (
          <div className="mods-conflict-more">
            {t("mods.conflictsMore", { count: conflicts.length - 50 })}
          </div>
        )}
      </div>
    </div>
  );
}
