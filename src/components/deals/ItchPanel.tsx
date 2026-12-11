import { memo, useCallback } from "react";
import { Gamepad2 } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { ItchGameSummary } from "../../types/itch";
import { useLanguage } from "../../context/LanguageContext";
import { Button } from "../ui";
import DealsResults from "./DealsResults";
import ItchCard from "./ItchCard";

interface ItchPanelProps {
  games: ItchGameSummary[];
  total: number;
  loading: boolean;
  error: string | null;
  density: ViewDensity;
  hasMore: boolean;
  loadingMore: boolean;
  ownedOnly: boolean;
  authenticated: boolean;
  onLoadMore: () => void;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: ItchGameSummary) => void;
  onReload: () => void;
  onResetFilters: () => void;
  onSignIn: () => void;
}

/** Stable identities: DealsResults keys its pagination diff on `getItemKey`. */
const getItemKey = (game: ItchGameSummary) => game.id;
const EMPTY_ICON = <Gamepad2 size={22} strokeWidth={1.6} />;

/** Source tab: the itch.io catalogue (or the signed-in account's purchases). */
function ItchPanelBase({
  games,
  total,
  loading,
  error,
  density,
  hasMore,
  loadingMore,
  ownedOnly,
  authenticated,
  onLoadMore,
  onOpenUrl,
  onInspect,
  onReload,
  onResetFilters,
  onSignIn,
}: ItchPanelProps) {
  const { t } = useLanguage();
  const needsSignIn = ownedOnly && !authenticated && !loading && !error;

  const renderItem = useCallback(
    (game: ItchGameSummary, index: number) => (
      <ItchCard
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
    <div className="deals-itch">
      {needsSignIn && (
        <div className="itch-notice">
          <div className="itch-notice__text">
            <strong>{t("itch.signInTitle")}</strong>
            <span>{t("itch.signInBody")}</span>
          </div>
          <Button variant="primary" size="md" onClick={onSignIn}>
            {t("itch.signIn")}
          </Button>
        </div>
      )}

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
        skeletonCount={12}
        emptyIcon={EMPTY_ICON}
        emptyMessage={ownedOnly ? t("itch.emptyLibrary") : t("itch.emptyBrowse")}
        onRetry={onReload}
        onReset={onResetFilters}
      />

      {!loading && !error && hasMore && games.length > 0 && (
        <div className="deals-load-more">
          <Button
            variant="secondary"
            size="md"
            isLoading={loadingMore}
            onClick={onLoadMore}
          >
            {t("deals.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

export default memo(ItchPanelBase);
