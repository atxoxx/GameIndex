// Handheld layout - Steam Deck home.
//
// Tuned for 1280x800: one compact hero (art, title, meta, actions), two
// wide shelves and a short system row. No full-bleed backdrop and no
// side rails, so nothing important lives outside the 16:10 frame.

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, Settings } from "lucide-react";
import { useLanguage } from "../../../../context/LanguageContext";
import { useGames } from "../../../../context/GameContext";
import { extractYear, truncate } from "../../bigscreenFormat";
import { gameDisplayName, type Game } from "../../../../types/game";
import { useFocusable } from "../../../../hooks/useFocusable";
import { useHomeSections } from "../useHomeSections";
import { useHomeSelection } from "../useHomeSelection";
import { GameShelf } from "../shared";
import HomeHeroActions from "../HomeHeroActions";
import HomeEmpty from "../HomeEmpty";
import BigScreenActionSheet from "../../BigScreenActionSheet";

const DESCRIPTION_MAX = 180;

export default function HandheldHome() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const { launchGame, runningGameIds, setSelectedGameId, updateGame } = useGames();
  const sections = useHomeSections();
  const selection = useHomeSelection(sections.pool);
  const [actionGame, setActionGame] = useState<Game | null>(null);
  const game = selection.focused;

  const downloadsProps = useFocusable(() => navigate("/downloads"));
  const settingsProps = useFocusable(() => navigate("/settings"));

  if (!game) {
    return (
      <div className="bst-home bst-home--handheld bsh-home" data-layout="handheld">
        <HomeEmpty onBrowse={() => navigate("/library")} />
      </div>
    );
  }

  const year = extractYear(game.releaseDate);
  const art = game.iconUrl ?? game.coverArtUrl;

  return (
    <div className="bst-home bst-home--handheld bsh-home" data-layout="handheld">
      <section className="bsh-hero" aria-label={gameDisplayName(game)}>
        <div className="bsh-hero-art">
          {art ? <img src={art} alt="" aria-hidden="true" /> : null}
        </div>
        <div className="bsh-hero-copy">
          <h2>{gameDisplayName(game)}</h2>
          <span className="bsh-hero-meta">
            {game.platform}
            {year ? ` · ${year}` : ""}
            {game.playTime ? ` · ${game.playTime}` : ""}
          </span>
          <p>{truncate(game.description || t("bigscreen.gameHub.noDescription"), DESCRIPTION_MAX)}</p>
        </div>
        <div className="bsh-hero-actions">
          <HomeHeroActions
            game={game}
            isRunning={selection.isRunning}
            onPlay={() => selection.play(game)}
            onOpen={() => selection.open(game)}
            autoFocusPrimary
          />
        </div>
      </section>

      <div className="bsh-shelves">
        <GameShelf
          title={t("lib.rail.continue.title")}
          games={sections.continuePlaying}
          onSelect={selection.open}
          railId="handheld-continue"
          variant="wide"
          autoFocusFirst
          onLongPress={setActionGame}
        />
        <GameShelf
          title={t("lib.rail.recentlyAdded.title")}
          games={sections.recentlyAdded}
          onSelect={selection.open}
          railId="handheld-recent"
          variant="wide"
          onLongPress={setActionGame}
        />
      </div>

      <div className="bsh-quick">
        <button type="button" className="bsh-quick-tile" {...downloadsProps}>
          <Download size={20} aria-hidden="true" />
          <span>{t("nav.downloads")}</span>
        </button>
        <button type="button" className="bsh-quick-tile" {...settingsProps}>
          <Settings size={20} aria-hidden="true" />
          <span>{t("bigscreen.shell.system")}</span>
        </button>
      </div>

      <BigScreenActionSheet
        game={actionGame}
        isRunning={actionGame ? runningGameIds.includes(actionGame.id) : false}
        onClose={() => setActionGame(null)}
        onPlay={(target) => {
          setActionGame(null);
          launchGame(target);
        }}
        onInstall={(target) => {
          setActionGame(null);
          setSelectedGameId(target.id);
          navigate(`/library/${target.id}`);
        }}
        onDetails={(target) => {
          setActionGame(null);
          setSelectedGameId(target.id);
          navigate(`/library/${target.id}`);
        }}
        onToggleFavorite={(target) => {
          updateGame(target.id, { favorite: !target.favorite });
          setActionGame(null);
        }}
      />
    </div>
  );
}
