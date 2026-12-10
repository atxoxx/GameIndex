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

  /**
   * Persist one artwork slot immediately. The `patch_game` invoke is awaited:
   * on failure the local slot state (and the dirty baseline / library patch)
   * roll back to the pre-pick refs and an error toast explains — a pick that
   * only *looked* saved is worse than one that visibly failed.
   */
  async function persistImageSlot(
    key: ArtworkSlot,
    value: string,
    sourceUrl?: string,
  ): Promise<boolean> {
    const slot = key === "banner" ? "hero" : key;
    const prevValue =
      slot === "icon" ? editIcon : slot === "cover" ? editCover : slot === "hero" ? editHero : editLogo;
    const prevSource =
      slot === "cover" ? editCoverSource : slot === "logo" ? editLogoSource : undefined;
    const nextSource =
      slot === "cover" || slot === "logo"
        ? (sourceUrl ?? (/^https:\/\//i.test(value) ? value : undefined))
        : undefined;

    const draftKey = { icon: "editIcon", cover: "editCover", hero: "editHero", logo: "editLogo" }[slot];
    const sourceKey = slot === "cover" ? "editCoverSource" : slot === "logo" ? "editLogoSource" : null;
    const applyBaseline = (slotValue: string, slotSource: string | undefined) =>
      markBaseline({
        [draftKey]: slotValue,
        ...(sourceKey ? { [sourceKey]: slotSource } : {}),
      });
    const applyLocal = (slotValue: string, slotSource: string | undefined) => {
      setImageSlot(key, slotValue);
      if (slot === "cover") setEditCoverSource(slotSource);
      else if (slot === "logo") setEditLogoSource(slotSource);
      applyBaseline(slotValue, slotSource);
      updateGame(game.id, artworkPatch(key, slotValue, slotSource));
    };

    applyLocal(value, nextSource);
    try {
      // Persist only the touched artwork column through the merge-safe
      // `patch_game`. A full-row `save_game` built from a stale snapshot could
      // roll back another slot (or wipe the heavy media arrays) when the user
      // picks several images, so the targeted patch is what makes each
      // selection stick. `null` clears a column because `patch_game` leaves
      // absent keys untouched.
      await invoke("patch_game", {
        id: game.id,
        patch: artworkDbPatch(key, value, sourceUrl),
      });
      return true;
    } catch (err) {
      console.warn(`Immediate artwork persist failed for ${game.name}:`, err);
      applyLocal(prevValue, prevSource);
      showToast(
        t("edit.toast.imageApplyFailed", { error: String(err) }),
        "error",
      );
      return false;
    }
  }

  function artworkSavedToast(key: ArtworkSlot) {
    showToast(
      t("editExtras.artworkSaved", { slot: t(ARTWORK_SLOT_LABEL_KEYS[key]) }),
      "success"
    );
  }

  async function applyRemoteImage(slot: ArtworkSlot, url: string): Promise<boolean> {
    // No optimistic preview set here: `persistImageSlot` captures the
    // pre-pick refs for rollback, and an early set would poison them.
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
      const persisted = await persistImageSlot(slot, assetUrl, url);
      if (!persisted) return false;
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
          const persisted = await persistImageSlot(key, assetUrl);
          if (!persisted) return;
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

  async function handleRemoveImage(key: ImageSlot) {
    const removed = await persistImageSlot(key, "");
    if (!removed) return;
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
    void (async () => {
      for (const slot of slots) await persistImageSlot(slot, "");
      setArtworkFilesVersion((value) => value + 1);
    })();
  }

  /** Local filesystem path behind a stored artwork ref, when it has one.
   *  Remote/data refs return null and are always restorable. */
  function localPathFromArtworkUrl(url: string): string | null {
    if (!url) return null;
    const match =
      /^giasset:\/\/local\/(.+)$/i.exec(url) ??
      /^https?:\/\/asset\.localhost\/(.+)$/i.exec(url) ??
      /^asset:\/\/localhost\/(.+)$/i.exec(url);
    if (!match) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  /**
   * Restore the on-open artwork refs via the same immediate-save path.
   * Slots whose original file no longer exists on disk (deleted while the
   * editor was open) are skipped — restoring them would point the library
   * at a dead asset. Existence is probed with `check_paths_exist`.
   */
  async function restoreOriginalArtwork() {
    const candidates: Array<{ key: ImageSlot; value: string; source: string | undefined }> = [];
    if (editIcon !== originalArtwork.icon) candidates.push({ key: "icon", value: originalArtwork.icon, source: undefined });
    if (editCover !== originalArtwork.cover || editCoverSource !== originalArtwork.coverSource) {
      candidates.push({ key: "cover", value: originalArtwork.cover, source: originalArtwork.coverSource });
    }
    if (editHero !== originalArtwork.hero) candidates.push({ key: "hero", value: originalArtwork.hero, source: undefined });
    if (editLogo !== originalArtwork.logo || editLogoSource !== originalArtwork.logoSource) {
      candidates.push({ key: "logo", value: originalArtwork.logo, source: originalArtwork.logoSource });
    }
    if (candidates.length === 0) return;

    const localPaths = candidates
      .map((c) => localPathFromArtworkUrl(c.value))
      .filter((p): p is string => Boolean(p));
    const missing = new Set<string>();
    if (localPaths.length > 0) {
      try {
        const flags = await invoke<boolean[]>("check_paths_exist", { paths: localPaths });
        if (Array.isArray(flags)) {
          localPaths.forEach((p, i) => {
            if (flags[i] === false) missing.add(p);
          });
        }
      } catch {
        // Probe unavailable: restore everything (previous behavior).
      }
    }

    for (const candidate of candidates) {
      const local = localPathFromArtworkUrl(candidate.value);
      if (local && missing.has(local)) continue;
      await persistImageSlot(candidate.key, candidate.value, candidate.source);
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
