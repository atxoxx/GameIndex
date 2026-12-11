import { memo, useCallback } from "react";
import { Gamepad2 } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { GamePassGame } from "../../types/deals";
import { useLanguage } from "../../context/LanguageContext";
import GamePassCard from "./GamePassCard";
import DealsResults from "./DealsResults";

interface GamePassPanelProps {
  games: GamePassGame[];
  total: number;
  loading: boolean;
  error: string | null;
  density: ViewDensity;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: GamePassGame) => void;
  onReload: () => void;
  onResetFilters: () => void;
}

/** Stable identities: DealsResults keys its pagination diff on `getItemKey`. */
const getItemKey = (game: GamePassGame) => game.id;
const EMPTY_ICON = <Gamepad2 size={22} strokeWidth={1.6} />;

/** Source tab: the Xbox Game Pass catalogue. */
function GamePassPanelBase({
  games,
  total,
  loading,
  error,
  density,
  onOpenUrl,
  onInspect,
  onReload,
  onResetFilters,
}: GamePassPanelProps) {
  const { t } = useLanguage();

  const renderItem = useCallback(
    (game: GamePassGame, index: number) => (
      <GamePassCard
        key={game.id}
        game={game}
        density={density}
        index={index}
        onOpenUrl={onOpenUrl}
        onInspect={onInspect}
      />
    ),
    [density, onOpenUrl, onInspect],
  );

  return (
    <DealsResults
      loading={loading}
      error={error}
      empty={total === 0}
      shown={games.length}
      total={total}
      density={density}
      items={games}
      getItemKey={getItemKey}
      renderItem={renderItem}
      skeletonCount={8}
      emptyIcon={EMPTY_ICON}
      emptyMessage={t("deals.emptyGamepass")}
      onRetry={onReload}
      onReset={onResetFilters}
    />
  );
}

export default memo(GamePassPanelBase);
