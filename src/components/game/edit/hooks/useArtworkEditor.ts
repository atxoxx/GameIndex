import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { useGames } from "../../../../context/GameContext";
import { useToast } from "../../../../context/ToastContext";
import { useLanguage } from "../../../../context/LanguageContext";
import { ARTWORK_SLOT_LABEL_KEYS } from "../editConstants";
import {
  artworkDbPatch,
  artworkPatch,
  freshAssetUrl,
  type ArtworkSlot,
} from "../draftMapping";
import { toWebviewAssetUrl } from "../../../../utils/artworkUrl";
import type { Game } from "../../../../types/game";

type ImageSlot = "icon" | "cover" | "hero" | "logo";

export interface UseArtworkEditorArgs {
  game: Game;
  markBaseline: (updates: Record<string, unknown>) => void;
}

/**
 * Artwork slot editor: the four illustration URLs + their source URLs, the
 * shared search query, and all pick / download / remove / apply actions.
 * Artwork writes through to the DB immediately and moves the dirty baseline.
 */
export function useArtworkEditor({ game, markBaseline }: UseArtworkEditorArgs) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const { updateGame } = useGames();

  const [editIcon, setEditIcon] = useState(game.iconUrl || "");
  const [editCover, setEditCover] = useState(game.coverArtUrl || "");
  const [editHero, setEditHero] = useState(game.bannerUrl || "");
  const [editLogo, setEditLogo] = useState(game.logoUrl || "");
  const [editCoverSource, setEditCoverSource] = useState(game.coverSourceUrl);
  const [editLogoSource, setEditLogoSource] = useState(game.logoSourceUrl);
  // Artwork search title is shared by all four illustration slots and kept
  // while the modal stays open (switching sections or slots does not reset it).
  const [artworkSearchQuery, setArtworkSearchQuery] = useState(game.name);
  const [artworkFilesVersion, setArtworkFilesVersion] = useState(0);
  const [mediaFetchSlot, setMediaFetchSlot] = useState<ImageSlot | null>(null);
  const [fetchingImageKey, setFetchingImageKey] = useState<string | null>(null);

  // Snapshot taken when the editor opens. Artwork picks persist immediately,
  // so Cancel must restore these exact refs through the same save path.
  const originalArtwork = {
    icon: game.iconUrl || "",
    cover: game.coverArtUrl || "",
    hero: game.bannerUrl || "",
    logo: game.logoUrl || "",
    coverSource: game.coverSourceUrl,
    logoSource: game.logoSourceUrl,
  };

  function setImageSlot(key: ArtworkSlot, value: string) {
    const slot = key === "banner" ? "hero" : key;
    if (slot === "icon") setEditIcon(value);
    else if (slot === "cover") setEditCover(value);
    else if (slot === "hero") setEditHero(value);
    else setEditLogo(value);
  }

  function persistImageSlot(key: ArtworkSlot, value: string, sourceUrl?: string) {
    const patch = artworkPatch(key, value, sourceUrl);
    setImageSlot(key, value);
    if (key === "cover") {
      setEditCoverSource(sourceUrl ?? (/^https:\/\//i.test(value) ? value : undefined));
    } else if (key === "logo") {
      setEditLogoSource(sourceUrl ?? (/^https:\/\//i.test(value) ? value : undefined));
    }
    // Artwork writes through immediately, so it is already saved: move the
    // baseline with it to keep the unsaved-changes guard honest.
    const slot = key === "banner" ? "hero" : key;
    const draftKey = { icon: "editIcon", cover: "editCover", hero: "editHero", logo: "editLogo" }[slot];
    const sourceKey = slot === "cover" ? "editCoverSource" : slot === "logo" ? "editLogoSource" : null;
    markBaseline({
      [draftKey]: value,
      ...(sourceKey
        ? { [sourceKey]: sourceUrl ?? (/^https:\/\//i.test(value) ? value : undefined) }
        : {}),
    });
    updateGame(game.id, patch);
    // Persist only the touched artwork column through the merge-safe
    // `patch_game`. A full-row `save_game` built from a stale snapshot could
    // roll back another slot (or wipe the heavy media arrays) when the user
    // picks several images, so the targeted patch is what makes each
    // selection stick. `null` clears a column because `patch_game` leaves
    // absent keys untouched.
    invoke("patch_game", { id: game.id, patch: artworkDbPatch(key, value, sourceUrl) }).catch((err) =>
      console.warn(`Immediate artwork persist failed for ${game.name}:`, err)
    );
  }

  function artworkSavedToast(key: ArtworkSlot) {
    showToast(
      t("editExtras.artworkSaved", { slot: t(ARTWORK_SLOT_LABEL_KEYS[key]) }),
      "success"
    );
  }

  async function applyRemoteImage(slot: ArtworkSlot, url: string): Promise<boolean> {
    setImageSlot(slot, url);
    const relativePath = await invoke<string | null>("download_artwork", {
      gameId: game.id,
      slot: slot === "banner" ? "hero" : slot,
      url,
    });
    if (relativePath) {
      const assetUrl = freshAssetUrl(
        toWebviewAssetUrl(
          await invoke<string>("artwork_asset_url", { relativePath })
        )
      );
      persistImageSlot(slot, assetUrl, url);
      setArtworkFilesVersion((value) => value + 1);
      artworkSavedToast(slot);
      return true;
    }
    showToast(t("editExtras.failedToDownloadImage"), "error");
    return false;
  }

  function handleFetchImage(slot: ImageSlot) {
    // Open the focused search modal for manual title matching (remasters,
    // ports, fan projects). The inline gallery already lists the auto-fetched
    // sources under the pinned panel.
    setMediaFetchSlot(slot);
  }

  async function handleApplyFetchedImage(
    slot: ImageSlot,
    url: string
  ): Promise<void> {
    await applyRemoteImage(slot, url);
  }

  async function handlePickImage(key: ImageSlot) {
    try {
      const filePath = await open({
        multiple: false,
        directory: false,
        title: t("edit.dialog.selectImage", { slot: t(ARTWORK_SLOT_LABEL_KEYS[key]) }),
        filters: [{ name: t("edit.dialog.filter.images"), extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
      });
      if (filePath && typeof filePath === "string") {
        const relativePath = await invoke<string | null>("store_artwork_file", {
          gameId: game.id,
          slot: key,
          filePath,
        });
        if (relativePath) {
          const assetUrl = freshAssetUrl(
            toWebviewAssetUrl(
              await invoke<string>("artwork_asset_url", { relativePath })
            )
          );
          persistImageSlot(key, assetUrl);
          setArtworkFilesVersion((value) => value + 1);
          artworkSavedToast(key);
        } else {
          showToast(t("editExtras.failedToLoadImage"), "error");
        }
      }
    } catch (err) {
      showToast(t("editExtras.failedToLoadImage"), "error");
    }
  }

  function handleRemoveImage(key: ImageSlot) {
    persistImageSlot(key, "");
    setArtworkFilesVersion((value) => value + 1);
    showToast(
      t("editExtras.artworkRemoved", { slot: t(ARTWORK_SLOT_LABEL_KEYS[key]) }),
      "info"
    );
  }

  /** Called after the downloaded-files list removes a stored file. The
   *  backend already cleared the columns, so only the draft state needs to
   *  follow; `persistImageSlot` keeps the baseline in sync. */
  function clearArtworkSlots(slots: ImageSlot[]) {
    for (const slot of slots) persistImageSlot(slot, "");
    setArtworkFilesVersion((value) => value + 1);
  }

  /** Restore the on-open artwork refs via the same immediate-save path. */
  function restoreOriginalArtwork() {
    if (editIcon !== originalArtwork.icon) persistImageSlot("icon", originalArtwork.icon);
    if (editCover !== originalArtwork.cover || editCoverSource !== originalArtwork.coverSource) {
      persistImageSlot("cover", originalArtwork.cover, originalArtwork.coverSource);
    }
    if (editHero !== originalArtwork.hero) persistImageSlot("hero", originalArtwork.hero);
    if (editLogo !== originalArtwork.logo || editLogoSource !== originalArtwork.logoSource) {
      persistImageSlot("logo", originalArtwork.logo, originalArtwork.logoSource);
    }
    setArtworkFilesVersion((value) => value + 1);
  }

  const artworkChangedFromOpen =
    editIcon !== originalArtwork.icon ||
    editCover !== originalArtwork.cover ||
    editHero !== originalArtwork.hero ||
    editLogo !== originalArtwork.logo ||
    editCoverSource !== originalArtwork.coverSource ||
    editLogoSource !== originalArtwork.logoSource;

  async function handleApplyIgdbImage(imageUrl: string, slot: ArtworkSlot) {
    setFetchingImageKey(slot);
    try {
      await applyRemoteImage(slot, imageUrl);
    } catch (err) {
      showToast(t("edit.toast.imageApplyFailed", { error: String(err) }), "error");
    } finally {
      setFetchingImageKey(null);
    }
  }

  return {
    editIcon,
    editCover,
    editHero,
    editLogo,
    editCoverSource,
    editLogoSource,
    setEditIcon,
    setEditCover,
    setEditHero,
    setEditLogo,
    setEditCoverSource,
    setEditLogoSource,
    artworkSearchQuery,
    artworkFilesVersion,
    mediaFetchSlot,
    fetchingImageKey,
    setArtworkSearchQuery,
    setMediaFetchSlot,
    handleFetchImage,
    handleApplyFetchedImage,
    handlePickImage,
    handleRemoveImage,
    clearArtworkSlots,
    handleApplyIgdbImage,
    restoreOriginalArtwork,
    artworkChangedFromOpen,
    // Used by the metadata hook when a search result replaces the artwork.
    applyRemoteImage,
    bumpArtworkFilesVersion: () => setArtworkFilesVersion((value) => value + 1),
  };
}
