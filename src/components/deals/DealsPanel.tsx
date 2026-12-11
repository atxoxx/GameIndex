import { memo, useCallback } from "react";
import { Tag } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { DealGroup } from "../../pages/deals/dealsConstants";
import { useLanguage } from "../../context/LanguageContext";
import DealCard from "./DealCard";
import DealsResults from "./DealsResults";

interface DealsPanelProps {
  groups: DealGroup[];
  total: number;
  loading: boolean;
  error: string | null;
  density: ViewDensity;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (group: DealGroup) => void;
  onReload: () => void;
  onResetFilters: () => void;
}

/** Stable identities: DealsResults keys its pagination diff on `getItemKey`. */
const getItemKey = (group: DealGroup) => group.id;
const EMPTY_ICON = <Tag size={22} strokeWidth={1.6} />;

/** Source tab: IsThereAnyDeal rows collapsed into one card per game. */
function DealsPanelBase({
  groups,
  total,
  loading,
  error,
  density,
  onOpenUrl,
  onInspect,
  onReload,
  onResetFilters,
}: DealsPanelProps) {
  const { t } = useLanguage();

  const renderItem = useCallback(
    (group: DealGroup, index: number) => (
      <DealCard
        key={group.id}
        group={group}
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
      shown={groups.length}
      total={total}
      density={density}
      items={groups}
      getItemKey={getItemKey}
      renderItem={renderItem}
      skeletonCount={9}
      emptyIcon={EMPTY_ICON}
      emptyMessage={t("deals.emptyDeals")}
      onRetry={onReload}
      onReset={onResetFilters}
    />
  );
}

export default memo(DealsPanelBase);
