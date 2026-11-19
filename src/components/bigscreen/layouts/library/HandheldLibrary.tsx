// Handheld layout - Steam Deck library.
//
// The header and the selected strip are one compact line each so the
// grid keeps most of a 1280x800 screen. The filters stay in the header
// and the strip only appears while a card is focused.

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useLanguage } from "../../../../context/LanguageContext";
import { useGames } from "../../../../context/GameContext";
import type { Game } from "../../../../types/game";
import { extractYear } from "../../bigscreenFormat";
import HomeHeroActions from "../HomeHeroActions";
import TileGrid from "./TileGrid";
import type { LibraryLayoutProps } from "./types";
import BigScreenActionSheet from "../../BigScreenActionSheet";

export default function HandheldLibrary({
  games,
  total,
  focused,
  isRunning,
  filters,
  empty,
  onSelect,
  onPlay,
  autoFocusFirst,
}: LibraryLayoutProps) {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const { launchGame, runningGameIds, setSelectedGameId, updateGame } = useGames();
  const [actionGame, setActionGame] = useState<Game | null>(null);
  const year = focused ? extractYear(focused.releaseDate) : null;
  const art = focused ? focused.iconUrl ?? focused.coverArtUrl : null;

  return (
    <div
      className="bst-library bst-library--handheld bsh-library"
      data-layout="handheld"
    >
      <header className="bsh-lib-head">
        <h1>{t("bigscreen.home.allSoftware")}</h1>
        <span className="bsh-lib-count">
          {t("bigscreen.library.countOf", { count: games.length, total })}
        </span>
        <div className="bsh-lib-filters">{filters}</div>
      </header>

      {focused ? (
        <section className="bsh-selected" aria-label={focused.name}>
          <div className="bsh-selected-art">
            {art ? <img src={art} alt="" aria-hidden="true" /> : null}
          </div>
          <div className="bsh-selected-copy">
            <h2>{focused.name}</h2>
            <span className="bsh-selected-meta">
              {focused.platform}
              {year ? ` · ${year}` : ""}
              {focused.playTime ? ` · ${focused.playTime}` : ""}
            </span>
          </div>
          <div className="bsh-selected-actions">
            <HomeHeroActions
              game={focused}
              isRunning={isRunning}
              onPlay={onPlay}
              onOpen={() => onSelect(focused)}
              autoFocusPrimary={false}
            />
          </div>
        </section>
      ) : null}

      <TileGrid
        games={games}
        onSelect={onSelect}
        railId="handheld-grid"
        variant="wide"
        autoFocusFirst={autoFocusFirst}
        empty={empty}
        className="bsh-grid"
        onLongPress={setActionGame}
      />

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
