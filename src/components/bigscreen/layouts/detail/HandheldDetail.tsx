// Handheld layout - Steam Deck game page.
//
// One screen-wide header (back, art, title, meta, actions), a single
// facts row, then the section segments and their panels. Sized so the
// actions and the first facts stay visible at 1280x800 without scrolling.

import type { Game } from "../../../../types/game";
import { useLanguage } from "../../../../context/LanguageContext";
import { gameDisplayName } from "../../../../types/game";
import {
  DetailActions,
  DetailBack,
  DetailFactGrid,
  DetailMeta,
  DetailOverlays,
  DetailPanels,
  DetailProse,
  DetailSectionNav,
  useDetailController,
} from "./shared";

export default function HandheldDetail({ game }: { game: Game }) {
  const { t } = useLanguage();
  const controller = useDetailController(game, "/library");
  const art = game.iconUrl ?? game.coverArtUrl;

  return (
    <div
      className="bstd bstd--handheld bsh-detail"
      data-layout="handheld"
      ref={controller.rootRef}
    >
      <div className="bsh-detail-head">
        <DetailBack onBack={controller.onBack} />
        <div className="bsh-detail-art">
          {art ? <img src={art} alt="" aria-hidden="true" /> : null}
        </div>
        <div className="bsh-detail-copy">
          <h1>{gameDisplayName(game)}</h1>
          <DetailMeta game={game} />
          <p>{game.description || t("bigscreen.gameHub.noDescription")}</p>
          <div className="bsh-detail-actions">
            <DetailActions controller={controller} />
          </div>
        </div>
      </div>

      <div className="bsh-detail-facts">
        <DetailFactGrid game={game} />
      </div>

      <div className="bsh-detail-tabs">
        <DetailSectionNav controller={controller} variant="segments" railId="game-tabs" />
      </div>

      <div className="bsh-detail-panels">
        <DetailPanels
          controller={controller}
          overview={
            <div className="bstd-noverview">
              <DetailProse game={game} />
            </div>
          }
        />
      </div>

      <DetailOverlays controller={controller} />
    </div>
  );
}
