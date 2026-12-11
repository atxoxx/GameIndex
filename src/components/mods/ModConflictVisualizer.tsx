import { memo, useMemo } from "react";
import { useLanguage } from "../../context/LanguageContext";
import type { GameMod, ModConflict } from "../../types/mods";
import { buildModOrderIndex } from "./modOrder";

interface ModConflictVisualizerProps {
  selectedMod: GameMod;
  conflicts: ModConflict[];
  mods: GameMod[];
}

function ModConflictVisualizer({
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
            const conflictingMods = c.modIds
              .map((id) => modMap.get(id))
              .filter((m): m is GameMod => m !== undefined);

            // The backend only reports a winner when an enabled provider
            // exists; a disabled provider must never look like it wins.
            const winner = c.winnerModId ? modMap.get(c.winnerModId) : undefined;
            const winnerOrder = winner
              ? (orderByModId.get(winner.id) ?? -1) + 1
              : null;
            const isWinner = winner?.id === selectedMod.id;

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
                      : winnerOrder != null
                        ? t("mods.precedenceLoser", { order: String(winnerOrder) })
                        : t("mods.conflictNoWinner")}
                  </span>
                </div>
                <div className="mods-conflict-mods-row">
                  <span className="mods-conflict-label">{t("mods.filter.conflicts")}:</span>
                  {winner && (
                    <span className="mods-conflict-mod-chip winner">
                      {t("mods.conflictWinner", { name: winner.name })}
                    </span>
                  )}
                  {conflictingMods
                    .filter((m) => m.id !== selectedMod.id)
                    .map((m) => {
                      const order = (orderByModId.get(m.id) ?? -1) + 1;
                      const disabled = c.disabledModIds?.includes(m.id) ?? false;
                      return (
                        <span
                          key={m.id}
                          className={`mods-conflict-mod-chip${disabled ? " is-disabled" : ""}`}
                        >
                          #{order} {m.name}
                          {disabled ? ` · ${t("mods.conflictDisabled")}` : ""}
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

export default memo(ModConflictVisualizer);
