import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useGames } from "../../../../context/GameContext";
import { useToast } from "../../../../context/ToastContext";
import { useLanguage } from "../../../../context/LanguageContext";
import { getCachedInstalledVersion } from "../../../../hooks/useGameUpdateCheck";
import {
  type Game,
  type PlayStatus,
  type ReleaseDateInfo,
  type LanguageSupportInfo,
  gameDisplayName,
  gameIsVr,
  gameIsRecomp,
  parsePlayTime,
} from "../../../../types/game";

export interface UseGameDraftArgs {
  game: Game;
  markBaseline: (updates: Record<string, unknown>) => void;
}

/**
 * Core game draft: identity, catalog, storage, ratings and purchase-cost
 * fields plus their derived values and a few self-contained handlers.
 */
export function useGameDraft({ game, markBaseline }: UseGameDraftArgs) {
  const { showToast } = useToast();
  const { t } = useLanguage();
  const { isGameUntracked } = useGames();


  const [editName, setEditName] = useState(game.name);
  const [editDisplayName, setEditDisplayName] = useState(game.displayName || "");
  const [editPlatform, setEditPlatform] = useState(game.platform);
  const cachedVersion = getCachedInstalledVersion(game.id);
  const [editVersion, setEditVersion] = useState(game.version || cachedVersion || "");
  const [detectingVersion, setDetectingVersion] = useState(false);
  const [editPlayStatus, setEditPlayStatus] = useState<PlayStatus>(game.playStatus || "backlog");
  const [editUntracked, setEditUntracked] = useState(game.untracked ?? isGameUntracked(game.id));
  const [editDeveloper, setEditDeveloper] = useState(game.developer || "");
  const [editPublisher, setEditPublisher] = useState(game.publisher || "");
  const [editReleaseDate, setEditReleaseDate] = useState(game.releaseDate || "");
  const [editDescription, setEditDescription] = useState(game.description || "");
  const [editStoryline, setEditStoryline] = useState(game.storyline || "");

  const [editIgdbRating, setEditIgdbRating] = useState(game.igdbRating || 0);
  const [editCriticRating, setEditCriticRating] = useState(game.criticRating || 0);
  const [editGenres, setEditGenres] = useState<string[]>(game.genres || []);
  const [editThemes, setEditThemes] = useState<string[]>(game.themes || []);
  const [editGameModes, setEditGameModes] = useState<string[]>(game.gameModes || []);
  const [editPlayerPerspectives, setEditPlayerPerspectives] = useState<string[]>(game.playerPerspectives || []);
  const [editTimeToBeatMain, setEditTimeToBeatMain] = useState(game.timeToBeat?.normally ? Math.round(game.timeToBeat.normally / 3600) : 0);
  const [editTimeToBeatExtra, setEditTimeToBeatExtra] = useState(game.timeToBeat?.hastily ? Math.round(game.timeToBeat.hastily / 3600) : 0);
  const [editTimeToBeatComple, setEditTimeToBeatComple] = useState(game.timeToBeat?.completely ? Math.round(game.timeToBeat.completely / 3600) : 0);
  const [editSimilarGamesNames, setEditSimilarGamesNames] = useState<string[]>(
    game.similarGames ? game.similarGames.map((g) => g.name) : []
  );
  const [editCollection, setEditCollection] = useState(game.collection || "");
  const [editFranchise, setEditFranchise] = useState(game.franchise || "");
  const [editGameCategory, setEditGameCategory] = useState(game.gameCategory || "");
  const [editReleaseStatus, setEditReleaseStatus] = useState(game.releaseStatus || "");
  // VR flag: seed from the effective state (persisted flag or heuristic) so
  // the checkbox reflects what the badge already shows, and write an
  // explicit value on save to make the user's choice sticky.
  const [editIsVr, setEditIsVr] = useState(() => gameIsVr(game));
  const [editRecomp, setEditRecomp] = useState(() => gameIsRecomp(game));
  const [editAlternativeNames, setEditAlternativeNames] = useState<string[]>(game.alternativeNames || []);

  // Artwork state and actions live in `useArtworkEditor` below.
  const [editScreenshots, setEditScreenshots] = useState<string[]>(game.screenshots || []);
  const [editVideos, setEditVideos] = useState<string[]>(game.videos || []);
  const [editWebsites, setEditWebsites] = useState<string[]>(game.websites || []);

  const [editSizeBytes, setEditSizeBytes] = useState<number | undefined>(game.sizeBytes);
  const [editSizeRootPath, setEditSizeRootPath] = useState<string | undefined>(game.sizeRootPath);
  const [detectingSize, setDetectingSize] = useState(false);
  const [editMetadataSource, setEditMetadataSource] = useState(game.metadataSource || "");
  const [editMetadataUrl, setEditMetadataUrl] = useState(game.metadataUrl || "");
  const [editReleases, setEditReleases] = useState<ReleaseDateInfo[]>(game.releases || []);
  const [editLanguageSupports, setEditLanguageSupports] = useState<LanguageSupportInfo[]>(game.languageSupports || []);

  const [editPlaytimeHours, setEditPlaytimeHours] = useState<number>(
    Math.floor(parsePlayTime(game.playTime) / 60)
  );
  const [editPlaytimeMinutes, setEditPlaytimeMinutes] = useState<number>(
    parsePlayTime(game.playTime) % 60
  );

  // ── Purchase cost (v16) ──
  const [editCost, setEditCost] = useState<string>(
    game.purchaseCost != null ? String(game.purchaseCost) : ""
  );
  const [editCurrency, setEditCurrency] = useState<string>(
    game.purchaseCurrency || "USD"
  );
  const [prefillingCost, setPrefillingCost] = useState(false);
  /** How the current value got there: auto price lookup, or the user
   *  pressing "look up price". Drives the inline hint. */
  const [costSource, setCostSource] = useState<"auto" | "manual" | null>(null);
  const autoPrefilledRef = useRef(false);
  const parsedEditCost = parseFloat(editCost.replace(",", "."));
  const validEditCost =
    editCost.trim() !== "" && isFinite(parsedEditCost) && parsedEditCost >= 0;
  const editCostPerHour = validEditCost
    ? parsedEditCost / (parsePlayTime(game.playTime) / 60)
    : null;

  async function handlePrefillCost() {
    if (prefillingCost) return;
    setPrefillingCost(true);
    try {
      const res = await invoke<Record<string, { salePrice?: number | null; normalPrice?: number | null }>>(
        "fetch_game_prices_batch",
        { gameNames: [gameDisplayName(game) || game.name] }
      );
      const price = res && Object.values(res)[0];
      const cents = price?.salePrice ?? price?.normalPrice;
      if (cents == null || !isFinite(cents)) {
        showToast(t("edit.cost.prefillUnavailable"), "info");
      } else {
        setEditCost(cents.toFixed(2));
        if (!editCurrency) setEditCurrency("USD");
        setCostSource("manual");
        showToast(t("edit.cost.prefillDone"), "success");
      }
    } catch (err) {
      showToast(t("edit.cost.prefillError", { error: String(err) }), "error");
    } finally {
      setPrefillingCost(false);
    }
  }

  // Auto-fill from the price the app already knows for this title (the
  // CheapShark cache behind `fetch_game_prices_batch` is usually warm —
  // store cards request the same names). Runs once per modal open and
  // only when the user has not set a cost: a stored value always wins,
  // and a failed lookup is silent because the manual button remains.
  useEffect(() => {
    if (game.purchaseCost != null) return;
    if (autoPrefilledRef.current) return;
    autoPrefilledRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const res = await invoke<Record<string, { salePrice?: number | null; normalPrice?: number | null }>>(
          "fetch_game_prices_batch",
          { gameNames: [gameDisplayName(game) || game.name] }
        );
        if (cancelled) return;
        const price = res && Object.values(res)[0];
        const cents = price?.salePrice ?? price?.normalPrice;
        if (cents == null || !isFinite(cents) || cents < 0) return;
        const autoCost = cents.toFixed(2);
        const autoCurrency = game.purchaseCurrency ? undefined : "USD";
        setEditCost(autoCost);
        if (autoCurrency) setEditCurrency(autoCurrency);
        setCostSource("auto");
        // A suggestion is not an edit: keep the guard quiet until the user
        // actually changes the value or presses "Look up price".
        markBaseline({
          editCost: autoCost,
          ...(autoCurrency ? { editCurrency: autoCurrency } : {}),
        });
      } catch {
        // Offline / no match: leave the field empty; the button retries.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [game.id, game.purchaseCost, game.purchaseCurrency, game.name, game.displayName]);

  function resetPlaytimeEdits() {
    setEditPlaytimeHours(0);
    setEditPlaytimeMinutes(0);
  }

  // Deep link from the game page's empty value tile is handled by the shell,
  // which selects the Storage section before focusing the cost field.

  const lastSeenPlaytimeRef = useRef(game.playTime);
  useEffect(() => {
    if (game.playTime === lastSeenPlaytimeRef.current) return;
    lastSeenPlaytimeRef.current = game.playTime;
    const total = parsePlayTime(game.playTime);
    setEditPlaytimeHours(Math.floor(total / 60));
    setEditPlaytimeMinutes(total % 60);
  }, [game.playTime]);

  return {
    editName,
    setEditName,
    editDisplayName,
    setEditDisplayName,
    editPlatform,
    setEditPlatform,
    cachedVersion,
    editVersion,
    setEditVersion,
    detectingVersion,
    setDetectingVersion,
    editPlayStatus,
    setEditPlayStatus,
    editUntracked,
    setEditUntracked,
    editDeveloper,
    setEditDeveloper,
    editPublisher,
    setEditPublisher,
    editReleaseDate,
    setEditReleaseDate,
    editDescription,
    setEditDescription,
    editStoryline,
    setEditStoryline,
    editIgdbRating,
    setEditIgdbRating,
    editCriticRating,
    setEditCriticRating,
    editGenres,
    setEditGenres,
    editThemes,
    setEditThemes,
    editGameModes,
    setEditGameModes,
    editPlayerPerspectives,
    setEditPlayerPerspectives,
    editTimeToBeatMain,
    setEditTimeToBeatMain,
    editTimeToBeatExtra,
    setEditTimeToBeatExtra,
    editTimeToBeatComple,
    setEditTimeToBeatComple,
    editSimilarGamesNames,
    setEditSimilarGamesNames,
    editCollection,
    setEditCollection,
    editFranchise,
    setEditFranchise,
    editGameCategory,
    setEditGameCategory,
    editReleaseStatus,
    setEditReleaseStatus,
    editIsVr,
    setEditIsVr,
    editRecomp,
    setEditRecomp,
    editAlternativeNames,
    setEditAlternativeNames,
    editScreenshots,
    setEditScreenshots,
    editVideos,
    setEditVideos,
    editWebsites,
    setEditWebsites,
    editSizeBytes,
    setEditSizeBytes,
    editSizeRootPath,
    setEditSizeRootPath,
    detectingSize,
    setDetectingSize,
    editMetadataSource,
    setEditMetadataSource,
    editMetadataUrl,
    setEditMetadataUrl,
    editReleases,
    setEditReleases,
    editLanguageSupports,
    setEditLanguageSupports,
    editPlaytimeHours,
    setEditPlaytimeHours,
    editPlaytimeMinutes,
    setEditPlaytimeMinutes,
    editCost,
    setEditCost,
    editCurrency,
    setEditCurrency,
    prefillingCost,
    setPrefillingCost,
    costSource,
    setCostSource,
    parsedEditCost,
    validEditCost,
    editCostPerHour,
    handlePrefillCost,
    resetPlaytimeEdits,
  };
}
