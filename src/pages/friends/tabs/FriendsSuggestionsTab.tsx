import { useState, useMemo, useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "../../../context/LanguageContext";
import type { GameSuggestion, UserProfile, Friend, SuggestionReactionKind } from "../friendsTypes";
import type { PendingSuggestion } from "../../friendSuggestionSignal";
import SuggestionCard from "./SuggestionCard";
import {
  displayName,
  SuggestionIcon,
  PlusIcon,
  XIcon,
  coverForSharedGame,
  libraryCoverMap,
} from "../friendsUtils";
import { Button, Select } from "../../../components/ui";

interface FriendsSuggestionsTabProps {
  suggestions: GameSuggestion[];
  profile: UserProfile;
  friends: Friend[];
  libraryGames?: any[];
  wishlistGames: any[];
  /** Game requested from the Wishlist page's "share with friends" action. */
  prefillShare?: PendingSuggestion | null;
  /** Clears the prefill after it has been applied. */
  onPrefillConsumed?: () => void;
  onReact: (suggestionId: string, kind: SuggestionReactionKind) => void;
  onToggleWishlist: (gameId: string, gameName: string) => void;
  onAddComment: (suggestionId: string, text: string) => void;
  onCreateSuggestion: (sug: Omit<GameSuggestion, "id" | "comments" | "createdAt" | "updatedAt">) => void;
  onDeleteSuggestion: (suggestionId: string) => void;
  onOpenGame?: (gameId: string, gameName: string, slug?: string) => void;
}

export default function FriendsSuggestionsTab({
  suggestions,
  profile,
  friends,
  libraryGames = [],
  wishlistGames,
  prefillShare,
  onPrefillConsumed,
  onReact,
  onToggleWishlist,
  onAddComment,
  onCreateSuggestion,
  onDeleteSuggestion,
  onOpenGame,
}: FriendsSuggestionsTabProps) {
  const { t } = useLanguage();
  const [filterMode, setFilterMode] = useState<"all" | "by_me" | "to_me" | "added">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showCreateModal, setShowCreateModal] = useState(false);

  // Form state
  const [selectedWishlistGameId, setSelectedWishlistGameId] = useState("");
  const [targetFriend, setTargetFriend] = useState("All Friends");
  const [note, setNote] = useState("");

  const activeSuggestions = useMemo(() => {
    return suggestions.filter((s) => !s.deleted);
  }, [suggestions]);

  const localCovers = useMemo(() => libraryCoverMap(libraryGames), [libraryGames]);

  const wishlistCovers = useMemo(() => {
    const map = new Map<string, string>();
    wishlistGames.forEach((g) => {
      if (!g?.coverUrl) return;
      if (g.id != null) map.set(String(g.id), g.coverUrl);
      if (g.slug) map.set(String(g.slug), g.coverUrl);
      const name = String(g.name ?? "").trim().toLowerCase();
      if (name) map.set(`name:${name}`, g.coverUrl);
    });
    return map;
  }, [wishlistGames]);

  const coverFor = (sug: GameSuggestion): string | undefined =>
    coverForSharedGame(
      { id: sug.gameId, name: sug.gameName, coverUrl: sug.coverUrl },
      localCovers,
    ) ??
    wishlistCovers.get(sug.gameId) ??
    wishlistCovers.get(`name:${sug.gameName.trim().toLowerCase()}`);

  // A "share with friends" request from the Wishlist page opens this tab with
  // the dialog already primed on that game.
  useEffect(() => {
    if (!prefillShare) return;
    const keyOf = (g: any) => String(g.id || g.slug || g.name);
    const match = wishlistGames.find(
      (g) =>
        (g.slug != null && String(g.slug) === prefillShare.gameId) ||
        (g.id != null && String(g.id) === prefillShare.gameId) ||
        (!!prefillShare.gameName && g.name === prefillShare.gameName)
    );
    if (match) setSelectedWishlistGameId(keyOf(match));
    setShowCreateModal(true);
    onPrefillConsumed?.();
  }, [prefillShare, wishlistGames, onPrefillConsumed]);

  const myWishlistGameIds = useMemo(() => {
    return new Set(wishlistGames.map((g) => String(g.id || g.slug || g.name)));
  }, [wishlistGames]);

  const filteredSuggestions = useMemo(() => {
    let list = [...activeSuggestions];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (s) =>
          (s.gameName || "").toLowerCase().includes(q) ||
          (s.suggestedBy || "").toLowerCase().includes(q) ||
          (s.note || "").toLowerCase().includes(q)
      );
    }

    if (filterMode === "by_me") {
      list = list.filter((s) => s.suggestedBy === profile.name);
    } else if (filterMode === "to_me") {
      list = list.filter(
        (s) => s.suggestedTo === profile.name || s.suggestedTo === "All Friends"
      );
    } else if (filterMode === "added") {
      list = list.filter((s) => myWishlistGameIds.has(s.gameId));
    }

    list.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    return list;
  }, [activeSuggestions, searchQuery, filterMode, profile.name, myWishlistGameIds]);

  // Resolve each card's cover once per data change instead of spreading a
  // fresh suggestion object for every card on every render — the memoised
  // cards compare the suggestion by identity.
  const decoratedSuggestions = useMemo(
    () =>
      filteredSuggestions.map((sug) => ({
        ...sug,
        coverUrl: coverFor(sug),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredSuggestions, localCovers, wishlistCovers],
  );

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const chosenGame = wishlistGames.find((g) => String(g.id || g.slug || g.name) === selectedWishlistGameId);
    if (!chosenGame) return;

    onCreateSuggestion({
      gameId: String(chosenGame.id || chosenGame.slug || chosenGame.name),
      gameName: chosenGame.name,
      coverUrl: chosenGame.coverUrl || chosenGame.coverArtUrl,
      slug: chosenGame.slug || undefined,
      suggestedBy: profile.name,
      suggestedTo: targetFriend,
      note: note.trim(),
      reactions: {},
    });

    setShowCreateModal(false);
    setSelectedWishlistGameId("");
    setTargetFriend("All Friends");
    setNote("");
  };

  return (
    <div className="friends-suggestions-section">
      <div className="suggestions-toolbar">
        <div className="suggestions-search-wrapper">
          <input
            type="text"
            className="profile-input suggestions-search-input"
            placeholder={t("friendsPage.searchSuggestionsPlaceholder")}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="friends-sort-wrapper">
          <Select
            className="friends-sort-select"
            size="sm"
            value={filterMode}
            onChange={(e) => setFilterMode(e.target.value as any)}
            aria-label={t("library.filter.status")}
            options={[
              { value: "all", label: t("friends.all") },
              { value: "to_me", label: t("friendsPage.sharedWithYou") },
              { value: "by_me", label: t("friendsPage.sharedByYou") },
              { value: "added", label: t("friendsPage.inWishlist") },
            ]}
          />
        </div>

        <Button variant="primary" size="sm" leftIcon={<PlusIcon />}
          type="button"
          onClick={() => setShowCreateModal(true)}
          disabled={wishlistGames.length === 0}
        > {t("friendsPage.shareFromWishlist")} </Button>
      </div>

      {filteredSuggestions.length === 0 ? (
        <div className="friends-empty-state">
          <div className="friends-empty-icon">
            <SuggestionIcon />
          </div>
          <h3 className="friends-empty-title">{t("friendsPage.noSuggestionsYet")}</h3>
          <p className="friends-empty-desc">
            {wishlistGames.length === 0
              ? t("friendsPage.wishlistEmptyToAdd")
              : t("friendsPage.noSuggestionsDesc")}
          </p>
          {wishlistGames.length > 0 && (
            <Button variant="primary" size="md" leftIcon={<PlusIcon />}
              type="button"
              onClick={() => setShowCreateModal(true)}
            > {t("friendsPage.shareFromWishlist")} </Button>
          )}
        </div>
      ) : (
        <>
          <div className="friends-bulk">
            <span className="friends-bulk__count">
              {selectedIds.size} selected
            </span>
            <span className="friends-bulk__actions">
              <button
                type="button"
                onClick={() =>
                  setSelectedIds(
                    selectedIds.size === filteredSuggestions.length
                      ? new Set()
                      : new Set(filteredSuggestions.map((s) => s.id))
                  )
                }
              >
                {selectedIds.size === filteredSuggestions.length ? t("friendsPage.deselectAll") : t("friendsPage.selectAll")}
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  filteredSuggestions
                    .filter((s) => selectedIds.has(s.id) && !myWishlistGameIds.has(s.gameId))
                    .forEach((s) => onToggleWishlist(s.gameId, s.gameName));
                }}
              >
                {t("friendsPage.suggestionsAddToWishlist")}
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={() => {
                  filteredSuggestions
                    .filter(
                      (s) =>
                        selectedIds.has(s.id) && s.reactions?.[profile.name] !== "interest"
                    )
                    .forEach((s) => onReact(s.id, "interest"));
                }}
              >
                {t("friendsPage.suggestionsMarkInterested")}
              </button>
              <button type="button" disabled={selectedIds.size === 0} onClick={() => setSelectedIds(new Set())}>
                {t("common.clear")}
              </button>
            </span>
          </div>
          <div className="suggestions-feed-grid">
            {decoratedSuggestions.map((sug) => (
              <SuggestionCard
                key={sug.id}
                suggestion={sug}
                currentUserName={profile.name}
                inMyWishlist={myWishlistGameIds.has(sug.gameId)}
                onReact={onReact}
                onToggleWishlist={onToggleWishlist}
                onAddComment={onAddComment}
                onDelete={onDeleteSuggestion}
                onOpenGame={onOpenGame}
                selected={selectedIds.has(sug.id)}
                onToggleSelected={toggleSelected}
              />
            ))}
          </div>
        </>
      )}

      {/* Share from Wishlist Modal */}
      {showCreateModal &&
        createPortal(
          <div className="friends-modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="friends-modal-box friends-modal-lg" onClick={(e) => e.stopPropagation()}>
            <div className="friends-modal-header">
              <h2 className="friends-modal-title">
                <SuggestionIcon /> {t("friendsPage.shareFromWishlist")}
              </h2>
              <Button variant="ghost" size="sm" iconOnly leftIcon={<XIcon />}
                type="button"
                aria-label={t("common.close")}
                onClick={() => setShowCreateModal(false)}
                title={t("common.close")}
              ></Button>
            </div>

            <form onSubmit={handleCreateSubmit}>
              <div className="friends-modal-body">
                <div className="form-group">
                  <label className="form-label" htmlFor="suggestion-wishlist-game">
                    {t("friendsPage.selectWishlistGame")}
                  </label>
                  <Select
                    id="suggestion-wishlist-game"
                    className="ui-select--block"
                    value={selectedWishlistGameId}
                    onChange={(e) => setSelectedWishlistGameId(e.target.value)}
                    required
                    placeholder={t("friendsPage.chooseFromWishlist")}
                    options={wishlistGames.map((g) => ({
                      value: String(g.id || g.slug || g.name),
                      label: g.name,
                    }))}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="suggestion-target-friend">
                    {t("friendsPage.shareWithFriend")}
                  </label>
                  <Select
                    id="suggestion-target-friend"
                    className="ui-select--block"
                    value={targetFriend}
                    onChange={(e) => setTargetFriend(e.target.value)}
                    options={[
                      { value: "All Friends", label: t("friendsPage.allFriends") },
                      ...friends.map((f) => ({ value: f.name, label: displayName(f) })),
                    ]}
                  />
                </div>

                <div className="form-group">
                  <label className="form-label">{t("friendsPage.whyShareThisGame")}</label>
                  <textarea
                    className="profile-input"
                    rows={3}
                    placeholder={t("friendsPage.suggestionNotePlaceholder")}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>
              </div>

              <div className="friends-modal-footer">
                <Button variant="secondary" size="md"
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                > {t("common.cancel")} </Button>
                <Button variant="primary" size="md" leftIcon={<PlusIcon />} type="submit"  disabled={!selectedWishlistGameId}> {t("friendsPage.shareSuggestion")} </Button>
              </div>
            </form>
          </div>
          </div>,
          document.body
        )}
    </div>
  );
}
