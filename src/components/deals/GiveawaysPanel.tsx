import { memo, useCallback } from "react";
import { Gift } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { Giveaway } from "../../types/deals";
import { useLanguage } from "../../context/LanguageContext";
import GiveawayCard from "./GiveawayCard";
import DealsResults from "./DealsResults";

interface GiveawaysPanelProps {
  giveaways: Giveaway[];
  total: number;
  loading: boolean;
  error: string | null;
  density: ViewDensity;
  now: number;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (giveaway: Giveaway) => void;
  onReload: () => void;
  onResetFilters: () => void;
}

/** Stable identities: DealsResults keys its pagination diff on `getItemKey`. */
const getItemKey = (giveaway: Giveaway) => giveaway.id;
const EMPTY_ICON = <Gift size={22} strokeWidth={1.6} />;

/** Source tab: free games with live claim countdowns. */
function GiveawaysPanelBase({
  giveaways,
  total,
  loading,
  error,
  density,
  now,
  onOpenUrl,
  onInspect,
  onReload,
  onResetFilters,
}: GiveawaysPanelProps) {
  const { t } = useLanguage();

  const renderItem = useCallback(
    (giveaway: Giveaway, index: number) => (
      <GiveawayCard
        key={giveaway.id}
        giveaway={giveaway}
        density={density}
        index={index}
        now={now}
        onOpenUrl={onOpenUrl}
        onInspect={onInspect}
      />
    ),
    // `now` is a dep on purpose: countdown cards re-render on the clock tick.
    [density, now, onOpenUrl, onInspect],
  );

  return (
    <DealsResults
      loading={loading}
      error={error}
      empty={total === 0}
      shown={giveaways.length}
      total={total}
      density={density}
      items={giveaways}
      getItemKey={getItemKey}
      renderItem={renderItem}
      skeletonCount={6}
      emptyIcon={EMPTY_ICON}
      emptyMessage={t("deals.emptyGiveaways")}
      onRetry={onReload}
      onReset={onResetFilters}
    />
  );
}

export default memo(GiveawaysPanelBase);
