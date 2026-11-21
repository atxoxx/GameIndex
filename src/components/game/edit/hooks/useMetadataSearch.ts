import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

import { useGames } from "../../../../context/GameContext";
import { useToast } from "../../../../context/ToastContext";
import { useLanguage } from "../../../../context/LanguageContext";
import type { Game, GameMetadataResult } from "../../../../types/game";
import { toWebviewAssetUrl } from "../../../../utils/artworkUrl";
import { freshAssetUrl } from "../draftMapping";

export interface UseMetadataSearchArgs {
  game: Game;
  /** Live title draft — an edited title overrides the stored Steam appid. */
  editName: string;
  /** Routes a draft field update through the controller's typed setter map. */
  applyDraft: (patch: Record<string, unknown>) => void;
  setArtworkSearchQuery: (updater: (query: string) => string) => void;
  bumpArtworkFilesVersion: () => void;
}

/**
 * Remote metadata search and application: owns the result list / panel state
 * and writes accepted results into the draft through `applyDraft`.
 */
export function useMetadataSearch({
  game,
  editName,
  applyDraft,
  setArtworkSearchQuery,
  bumpArtworkFilesVersion,
}: UseMetadataSearchArgs) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { updateGame } = useGames();

  const [fetchingMetadata, setFetchingMetadata] = useState(false);
  const [metadataResults, setMetadataResults] = useState<GameMetadataResult[]>([]);
  const [showMetadataPanel, setShowMetadataPanel] = useState(false);
  const [applyingMetadata, setApplyingMetadata] = useState(false);

  async function searchMetadata(): Promise<GameMetadataResult[]> {
    return invoke("search_game_metadata", {
      gameName: editName.trim() || game.name,
      steamAppId: editName.trim() ? undefined : game.steamAppId,
    });
  }

  /**
   * A result can tell us the stored Steam appid named another game (legacy
   * fuzzy lookups matched e.g. `Star Citizen` to `Citizen Sleeper 2`). Drop it
   * from both the live game and SQLite so the next fetch/artwork lookup uses
   * the title instead of the wrong appid.
   */
  async function discardMismatchedSteamAppId(results: GameMetadataResult[]) {
    if (!results.some((result) => result.steamAppIdMismatch)) return;
    updateGame(game.id, { steamAppId: undefined, igdbId: undefined });
    try {
      await invoke("patch_game", {
        id: game.id,
        patch: { steamAppId: 0, igdbId: null },
      });
    } catch (err) {
      console.warn(`Failed to clear the stale Steam appid for ${game.name}:`, err);
    }
  }

  async function handleFetchMetadata() {
    setFetchingMetadata(true);
    setMetadataResults([]);
    setShowMetadataPanel(true);
    try {
      const results: GameMetadataResult[] = await searchMetadata();
      setMetadataResults(results);
      await discardMismatchedSteamAppId(results);
      if (results.length === 0) showToast(t("edit.toast.metadataNotFound"), "info");
    } catch (err) {
      showToast(t("edit.toast.metadataSearchFailed", { error: String(err) }), "error");
    } finally {
      setFetchingMetadata(false);
    }
  }

  async function handleApplyMetadata(result: GameMetadataResult) {
    setApplyingMetadata(true);
    try {
      await discardMismatchedSteamAppId([result]);
      const imageKeys = ["icon", "cover", "hero", "banner", "logo"] as const;
      const imageEntries = imageKeys
        .map((key) => [key, result.images[key]] as const)
        .filter(([, url]) => url != null);
      const downloadedEntries = await Promise.all(
        imageEntries.map(async ([key, url]) => {
          const relativePath = await invoke<string | null>("download_artwork", {
            gameId: game.id,
            slot: key === "banner" ? "hero" : key,
            url,
          });
          const assetUrl = relativePath
            ? freshAssetUrl(
                toWebviewAssetUrl(
                  await invoke<string>("artwork_asset_url", { relativePath })
                )
              )
            : undefined;
          return [key, assetUrl] as const;
        }),
      );
      const downloaded: Record<string, string | undefined> = Object.fromEntries(downloadedEntries);

      const iconUrl = downloaded.icon;
      const coverUrl = downloaded.cover || game.coverArtUrl;
      const heroUrl = downloaded.hero;
      const bannerUrl = downloaded.banner;
      const logoUrl = downloaded.logo;
      const finalBannerUrl = bannerUrl ?? heroUrl ?? undefined;

      applyDraft({
        editName: result.title || game.name,
        editDescription: result.description || "",
        editDeveloper: result.developer || "",
        editPublisher: result.publisher || "",
        editReleaseDate: result.releaseDate || "",
        editGenres: result.genres || [],
        editStoryline: result.storyline || "",
        editIgdbRating: result.igdbRating || 0,
        editCriticRating: result.criticRating || 0,
        editThemes: result.themes || [],
        editGameModes: result.gameModes || [],
        editPlayerPerspectives: result.playerPerspectives || [],
      });
      if (result.isVr != null) applyDraft({ editIsVr: result.isVr });
      if (result.recomp != null) applyDraft({ editRecomp: result.recomp });

      if (iconUrl) applyDraft({ editIcon: iconUrl });
      if (result.steamAppIdMismatch) {
        // The old artwork belonged to the game the stale appid named, not to
        // this title. Apply the new result's slots and clear the ones it
        // cannot fill instead of leaving the wrong cover/logo in place.
        applyDraft({
          editCover: downloaded.cover ?? "",
          editHero: finalBannerUrl ?? "",
          editLogo: downloaded.logo ?? "",
          ...(iconUrl ? {} : { editIcon: "" }),
        });
      } else {
        applyDraft({
          ...(coverUrl ? { editCover: coverUrl } : {}),
          ...(finalBannerUrl ? { editHero: finalBannerUrl } : {}),
          ...(logoUrl ? { editLogo: logoUrl } : {}),
        });
      }
      if (downloaded.cover) applyDraft({ editCoverSource: result.images.cover ?? undefined });
      if (downloaded.logo) applyDraft({ editLogoSource: result.images.logo ?? undefined });
      if (result.steamAppIdMismatch && !downloaded.cover) applyDraft({ editCoverSource: undefined });
      if (result.steamAppIdMismatch && !downloaded.logo) applyDraft({ editLogoSource: undefined });

      const fetchedExtra = result.timeToBeat?.mainExtra ?? result.timeToBeat?.hastily;
      applyDraft({
        editScreenshots: result.screenshots || [],
        editVideos: result.videos || [],
        editWebsites: result.websites || [],
        editTimeToBeatMain: result.timeToBeat?.normally ? Math.round(result.timeToBeat.normally / 3600) : 0,
        editTimeToBeatExtra: fetchedExtra ? Math.round(fetchedExtra / 3600) : 0,
        editTimeToBeatComple: result.timeToBeat?.completely ? Math.round(result.timeToBeat.completely / 3600) : 0,
        editSimilarGamesNames: result.similarGames ? result.similarGames.map((g) => g.name) : [],
        editReleases: result.releases || [],
        editLanguageSupports: result.languageSupports || [],
        editCollection: result.collection || "",
        editFranchise: result.franchise || "",
        editGameCategory: result.gameCategory || "",
        editReleaseStatus: result.releaseStatus || "",
        editAlternativeNames: result.alternativeNames || [],
        editMetadataSource: result.sourceName,
        editMetadataUrl: result.sourceUrl,
      });

      // Follow the corrected title when the artwork search was still the old
      // game name; a deliberately different search is kept.
      setArtworkSearchQuery((query) =>
        query.trim().toLowerCase() === game.name.trim().toLowerCase()
          ? result.title || game.name
          : query
      );
      bumpArtworkFilesVersion();

      showToast(t("edit.toast.metadataApplied", { source: result.sourceName }), "success");
      setShowMetadataPanel(false);
    } catch (err) {
      showToast(t("edit.toast.metadataApplyFailed", { error: String(err) }), "error");
    } finally {
      setApplyingMetadata(false);
    }
  }

  return {
    fetchingMetadata,
    metadataResults,
    showMetadataPanel,
    applyingMetadata,
    setShowMetadataPanel,
    handleFetchMetadata,
    handleApplyMetadata,
  };
}
