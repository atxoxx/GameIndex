import { Gamepad2 } from "lucide-react";
import type { ViewDensity } from "../../types/game";
import type { WebGameSource, WebGameSummary } from "../../types/webgames";
import { useLanguage } from "../../context/LanguageContext";
import { Button } from "../ui";
import DealsResults from "./DealsResults";
import WebGameCard from "./WebGameCard";

interface WebGamesPanelProps {
  source: WebGameSource;
  games: WebGameSummary[];
  total: number;
  loading: boolean;
  error: string | null;
  density: ViewDensity;
  hasMore: boolean;
  loadingMore: boolean;
  topOnly: boolean;
  onLoadMore: () => void;
  onOpenUrl: (url: string | null | undefined) => void;
  onInspect: (game: WebGameSummary) => void;
  onReload: () => void;
  onResetFilters: () => void;
}

/** Source grid for one portal (itch.io keeps its own richer panel). */
export default function WebGamesPanel({
  source,
  games,
  total,
  loading,
  error,
  density,
  hasMore,
  loadingMore,
  topOnly,
  onLoadMore,
  onOpenUrl,
  onInspect,
  onReload,
  onResetFilters,
}: WebGamesPanelProps) {
  const { t } = useLanguage();

  return (
    <div className="deals-webgames">
      <DealsResults
        loading={loading}
        error={error}
        empty={total === 0}
        shown={games.length}
        total={total}
        density={density}
        items={games}
        renderItem={(game, index) => (
          <WebGameCard
            key={`${game.source}-${game.id}`}
            game={game}
            density={density}
            index={index}
            onOpenUrl={onOpenUrl}
            onInspect={onInspect}
          />
        )}
        skeletonCount={12}
        emptyIcon={<Gamepad2 size={22} strokeWidth={1.6} />}
        emptyMessage={t("webgames.empty", { source })}
        onRetry={onReload}
        onReset={onResetFilters}
      />

      {topOnly && !loading && !error && games.length > 0 && (
        <p className="webgames-top-note">{t("webgames.topResults")}</p>
      )}

      {!topOnly && !loading && !error && hasMore && games.length > 0 && (
        <div className="deals-load-more">
          <Button variant="secondary" size="md" isLoading={loadingMore} onClick={onLoadMore}>
            {t("deals.loadMore")}
          </Button>
        </div>
      )}
    </div>
  );
}
