import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Activity,
  CalendarDays,
  ChartNoAxesColumn,
  Gamepad2,
  Lightbulb,
  ListOrdered,
  MessageSquare,
  Sparkles,
  Swords,
  Trophy,
  User,
  Users,
} from "lucide-react";
import PageWidget from "../../components/PageWidget";
import { SubTabs, type SubTabItem } from "../../components/ui/SubTabs";
import { useGames } from "../../context/GameContext";
import { useLanguage } from "../../context/LanguageContext";
import { useSettings, useWidgetVisible } from "../../context/SettingsContext";
import { useToast } from "../../context/ToastContext";
import { usePersistedState } from "../../hooks/usePersistedState";
import { useFriendsSync } from "../../sync/friends/FriendsSyncProvider";
import { startDmThreadId } from "../friendsStorage";
import { consumePendingSuggestion, onPendingSuggestion, type PendingSuggestion } from "../friendSuggestionSignal";
import type { Friend, FriendInvitation } from "./friendsTypes";
import type {
  FriendsHubTab,
  FriendsPlaySegment,
  FriendsStatsSegment,
  FriendsTabKey,
} from "./friendsTypes";
import { useFriendsPageController } from "./useFriendsPageController";
import { asPeerPubkey, classifyFriendsByConsent, peerPubkeyForThread } from "./friendsSyncHelpers";
import { isOnline, safeCurrentlyPlaying } from "./friendsUtils";
import { FriendsCockpit } from "./shared/FriendsCockpit";
import { FriendsHeroBand, type FriendsRosterFilter } from "./shared/FriendsHeroBand";
import { SegmentedControl } from "./shared/SegmentedControl";
import { FriendsRoster } from "./roster/FriendsRoster";
import { FriendDetailPane } from "./roster/FriendDetailPane";
import { FriendsDigest } from "./roster/FriendsDigest";
import FriendsActivityTab from "./tabs/FriendsActivityTab";
import FriendsDmsTab from "./tabs/FriendsDmsTab";
import FriendsSessionsTab from "./tabs/FriendsSessionsTab";
import FriendsRecsTab from "./tabs/FriendsRecsTab";
import FriendsSuggestionsTab from "./tabs/FriendsSuggestionsTab";
import FriendsCompareTab from "./tabs/FriendsCompareTab";
import FriendsLeaderboardTab from "./tabs/FriendsLeaderboardTab";
import FriendsRaceTab from "./tabs/FriendsRaceTab";
import FriendsProfileTab from "./tabs/FriendsProfileTab";
import AddFriendModal from "./modals/AddFriendModal";
import FriendsCirclesModal from "./modals/FriendsCirclesModal";
import FriendsSyncModal from "./modals/FriendsSyncModal";
import EditNicknameModal from "./modals/EditNicknameModal";
import "./friends.css";

const HUB_TABS: FriendsHubTab[] = ["friends", "activity", "messages", "sessions", "play", "stats", "profile"];
const PLAY_SEGMENTS: FriendsPlaySegment[] = ["recommendations", "suggestions"];
const STATS_SEGMENTS: FriendsStatsSegment[] = ["compare", "leaderboard", "race"];

export default function FriendsPage() {
  const navigate = useNavigate();
  const { t } = useLanguage();
  const { games, launchGame } = useGames();
  const { showToast } = useToast();
  const { isSimpleUi, dmReadReceipts } = useSettings();
  const subtabsVisible = useWidgetVisible("friends", "subtabs");
  const controller = useFriendsPageController();
  const { sendFriendRequest, removePeer } = useFriendsSync();

  const [activeTab, setActiveTab] = usePersistedState<FriendsHubTab>(
    "gamelib.friends.hub_v2",
    "friends",
    HUB_TABS
  );
  const [playSegment, setPlaySegment] = usePersistedState<FriendsPlaySegment>(
    "gamelib.friends.play.segment_v2",
    "recommendations",
    PLAY_SEGMENTS
  );
  const [statsSegment, setStatsSegment] = usePersistedState<FriendsStatsSegment>(
    "gamelib.friends.stats.segment_v2",
    "compare",
    STATS_SEGMENTS
  );

  const [selectedFriendId, setSelectedFriendId] = useState<string | null>(null);
  const [selectedCompareFriendId, setSelectedCompareFriendId] = useState("");
  const [rosterFilter, setRosterFilter] = useState<FriendsRosterFilter>("all");
  const [selectedDmId, setSelectedDmId] = useState<string | null>(null);
  const [selectedDmFriendName, setSelectedDmFriendName] = useState("");
  const [pendingSessionInvite, setPendingSessionInvite] = useState<string | null>(null);
  const [createSessionSignal, setCreateSessionSignal] = useState(0);

  const [showAddModal, setShowAddModal] = useState(false);
  const [showCirclesModal, setShowCirclesModal] = useState(false);
  const [showSyncModal, setShowSyncModal] = useState(false);
  const [nicknameModalFriend, setNicknameModalFriend] = useState<Friend | null>(null);
  const [pendingShare, setPendingShare] = useState<PendingSuggestion | null>(null);

  const isSecondaryTab = activeTab === "sessions" || activeTab === "play" || activeTab === "stats";
  const effectiveTab: FriendsHubTab = isSimpleUi || !subtabsVisible
    ? isSecondaryTab
      ? "friends"
      : activeTab
    : activeTab;

  const selectedFriend = useMemo(
    () => controller.friends.find((friend) => friend.id === selectedFriendId) || null,
    [controller.friends, selectedFriendId]
  );

  // Mutual consent is the line between "friend" and "request". Counts, the
  // roster total and every action menu follow it; pending records are shown
  // separately with their own accept / decline / resend controls.
  const acceptedFriends = useMemo(
    () => classifyFriendsByConsent(controller.friends).accepted,
    [controller.friends]
  );

  // Pubkey of the request we just queued, so the modal can stay open on the
  // "waiting for them to accept" state after the input is cleared.
  const [requestedPubkey, setRequestedPubkey] = useState<string | null>(null);
  const decodedPubkey = asPeerPubkey(controller.decodedFriend?.syncId);

  const pendingRequest = useMemo<FriendInvitation | null>(() => {
    const target = decodedPubkey ?? requestedPubkey;
    if (!target) return null;
    return controller.outgoingRequests.find((request) => asPeerPubkey(request.syncId) === target) ?? null;
  }, [decodedPubkey, requestedPubkey, controller.outgoingRequests]);

  const existingFriendName = useMemo(() => {
    if (!decodedPubkey) return null;
    const match = acceptedFriends.find((friend) => asPeerPubkey(friend.syncId) === decodedPubkey);
    return match ? match.nickname?.trim() || match.name : null;
  }, [decodedPubkey, acceptedFriends]);

  const handleSendRequest = (): boolean => {
    const target = decodedPubkey;
    const queued = controller.handleAddFriend();
    if (queued && target) setRequestedPubkey(target);
    return queued;
  };

  const handleResendRequest = useCallback(
    (syncId: string) => {
      const pubkey = asPeerPubkey(syncId) ?? syncId;
      sendFriendRequest(pubkey);
      showToast(t("friendsPage.requestResent"), "success");
    },
    [sendFriendRequest, showToast, t],
  );

  const handleCancelRequest = useCallback(
    (syncId: string) => {
      const pubkey = asPeerPubkey(syncId) ?? syncId;
      removePeer(pubkey);
      if (requestedPubkey === pubkey) setRequestedPubkey(null);
      showToast(t("friendsPage.requestCancelled"), "info");
    },
    [removePeer, requestedPubkey, showToast, t],
  );

  const go = useCallback(
    (tab: FriendsTabKey) => {
    if (tab === "dms") {
      setActiveTab("messages");
      return;
    }
    if (tab === "recs") {
      setPlaySegment("recommendations");
      setActiveTab("play");
      return;
    }
    if (tab === "suggestions") {
      setPlaySegment("suggestions");
      setActiveTab("play");
      return;
    }
    if (tab === "compare") {
      setStatsSegment("compare");
      setActiveTab("stats");
      return;
    }
    if (tab === "leaderboard") {
      setStatsSegment("leaderboard");
      setActiveTab("stats");
      return;
    }
    if (tab === "race") {
      setStatsSegment("race");
      setActiveTab("stats");
      return;
    }
      setActiveTab(tab);
    },
    [setActiveTab, setPlaySegment, setStatsSegment],
  );

  // Opening a destination consumes its badge. Activity owns every social
  // feed, so opening it clears their counters in one go.
  useEffect(() => {
    if (effectiveTab === "activity") controller.resetUnseen("activity");
    else if (effectiveTab === "messages") controller.resetUnseen("dms");
    else if (effectiveTab === "sessions") controller.resetUnseen("sessions");
    else if (effectiveTab === "play") {
      controller.resetUnseen(playSegment === "recommendations" ? "recs" : "suggestions");
    }
  }, [effectiveTab, playSegment]);

  // A friend removed from another surface must not leave a stale detail pane.
  useEffect(() => {
    if (selectedFriendId && !controller.friends.some((friend) => friend.id === selectedFriendId)) {
      setSelectedFriendId(null);
    }
  }, [controller.friends, selectedFriendId]);

  // The wishlist "share with friends" signal opens Play with the share dialog primed.
  useEffect(() => {
    const pending = consumePendingSuggestion();
    if (pending) {
      setPendingShare(pending);
      setPlaySegment("suggestions");
      setActiveTab("play");
    }
    return onPendingSuggestion((next) => {
      setPendingShare(next);
      setPlaySegment("suggestions");
      setActiveTab("play");
    });
  }, []);

  // Keep the open conversation marked read as messages arrive.
  useEffect(() => {
    if (effectiveTab !== "messages" || !selectedDmId) return;
    controller.markDmThreadRead(selectedDmId);
  }, [selectedDmId, effectiveTab, controller.dms]);

  // Roster rows are memoised, so this handler can be several renders old;
  // resolve the live thread list and profile through a ref.
  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  const handleMessageFriend = useCallback(
    (friend: Friend) => {
      const liveController = controllerRef.current;
      // Threads are re-keyed onto pubkeys by the sync engine, so resolve the
      // live thread through the peer pubkey first (as the DMs tab's new-chat
      // picker does); matching only display names would miss a pubkey thread
      // and open a second, name-keyed conversation beside it.
      const peer = asPeerPubkey(friend.syncId);
      const myPubkey = asPeerPubkey(liveController.profile.syncId);
      const live = liveController.dms.find((thread) => {
        if (thread.deleted) return false;
        if (
          peer &&
          peerPubkeyForThread(thread, liveController.friends, {
            myPubkey: liveController.profile.syncId,
            myName: liveController.profile.name,
          }) === peer
        ) {
          return true;
        }
        return (
          thread.participants.includes(liveController.profile.name) &&
          thread.participants.includes(friend.name)
        );
      });
      const threadId = live
        ? live.id
        : peer && myPubkey
          ? startDmThreadId(myPubkey, peer, liveController.dms)
          : startDmThreadId(liveController.profile.name, friend.name, liveController.dms);
      setSelectedDmId(threadId);
      setSelectedDmFriendName(friend.name);
      go("dms");
    },
    [go],
  );

  const handleInviteToSession = useCallback(
    (friend: Friend) => {
      setPendingSessionInvite(friend.name);
      setCreateSessionSignal((value) => value + 1);
      go("sessions");
      showToast(t("friendsPage.invitingToSession", { name: friend.name }), "info");
    },
    [go, showToast, t],
  );

  const handleOpenFriend = useCallback(
    (friend: Friend) => {
      setSelectedFriendId(friend.id);
      go("friends");
    },
    [go],
  );

  const handleCompareFromCard = useCallback(
    (friend: Friend) => {
      setSelectedCompareFriendId(friend.id);
      setStatsSegment("compare");
      go("compare");
    },
    [go, setStatsSegment],
  );

  const handleCompareById = useCallback(
    (friendId: string) => {
      setSelectedCompareFriendId(friendId);
      setStatsSegment("compare");
      go("compare");
    },
    [go, setStatsSegment],
  );

  const handleOpenGame = async (gameId: string, gameName: string, slug?: string) => {
    const next = await controller.handleOpenRecGame(gameId, gameName, slug);
    navigate(`/store/${next.slug}`);
  };

  const launchLibraryGame = (gameId: string) => {
    const match = games.find((game) => game.id === gameId);
    if (match) launchGame(match);
  };

  // One pass for both headline counts. Deliberately not memoised on
  // `acceptedFriends`: `isOnline` is time-derived (heartbeat age), so a memo
  // keyed only on the list identity would freeze the counts as time passes.
  // The in-game count uses the same blacklisted-app filter as the roster.
  let onlineCount = 0;
  let inGameCount = 0;
  for (const friend of acceptedFriends) {
    if (isOnline(friend)) onlineCount++;
    if (safeCurrentlyPlaying(friend.currentlyPlaying)) inGameCount++;
  }

  const navItems = useMemo<SubTabItem<FriendsHubTab>[]>(() => {
    const items: SubTabItem<FriendsHubTab>[] = [
      {
        id: "friends",
        label: t("friendsPage.friendList"),
        icon: Users,
        count: acceptedFriends.length,
      },
      {
        id: "activity",
        label: t("friends.tab.activity"),
        icon: Activity,
        count: controller.unseenCounts.sessions + controller.unseenCounts.recs + controller.unseenCounts.suggestions,
      },
      {
        id: "messages",
        label: t("friends.tab.messages"),
        icon: MessageSquare,
        count: controller.unseenCounts.dms,
      },
    ];

    if (subtabsVisible) {
      items.push(
        {
          id: "sessions",
          label: t("friendsPage.hubSessions"),
          icon: CalendarDays,
          count: controller.unseenCounts.sessions,
          className: "ui-complete-only",
        },
        {
          id: "play",
          label: t("friends.tab.play"),
          icon: Gamepad2,
          count: controller.unseenCounts.recs + controller.unseenCounts.suggestions,
          className: "ui-complete-only",
        },
        {
          id: "stats",
          label: t("friends.tab.stats"),
          icon: ChartNoAxesColumn,
          className: "ui-complete-only",
        },
      );
    }

    items.push({ id: "profile", label: t("friendsPage.hubProfile"), icon: User });
    return items;
  }, [acceptedFriends.length, controller.unseenCounts, subtabsVisible, t]);

  return (
    <div className="friends-page page">
      {controller.initError && (
        <div className="friends-init-error" role="alert">
          <span>{t("friendsPage.loadError", { error: controller.initError })}</span>
          <button type="button" onClick={() => void controller.retryInit()}>
            {t("friendsPage.retry")}
          </button>
        </div>
      )}
      <PageWidget page="friends" widget="friendsHeader">
        <div className="ui-item-friendsHeader">
          <FriendsCockpit
            profile={controller.profile}
            currentlyPlaying={controller.currentlyPlaying}
            onlineCount={onlineCount}
            totalFriends={acceptedFriends.length}
            inGameCount={inGameCount}
            syncPhase={controller.syncStatus.phase}
            manualSync={controller.syncStatus.manualSync}
            pendingPublish={controller.pendingPublish}
            lastSyncedTime={controller.lastSyncedTime}
            lastSyncMessage={controller.lastSyncMessage}
            invitations={controller.invitations}
            onAcceptInvitation={controller.handleAcceptInvitation}
            onDenyInvitation={controller.handleDenyInvitation}
            onAddFriend={() => setShowAddModal(true)}
            onStartSession={() => {
              setCreateSessionSignal((value) => value + 1);
              go("sessions");
            }}
            onManageCircles={() => setShowCirclesModal(true)}
            onEditProfile={() => go("profile")}
            onSyncNow={() => void controller.performSync(true)}
            onOpenDiagnostics={() => setShowSyncModal(true)}
          />
        </div>
      </PageWidget>

      <PageWidget page="friends" widget="friendsHero">
        <div className="ui-complete-only ui-item-kpis ui-item-friendsHero">
          <FriendsHeroBand
            friends={acceptedFriends}
            sessions={controller.sessions}
            myGameKeys={controller.myGameKeys}
            onFilter={(filter) => {
              setRosterFilter(filter);
              go("friends");
            }}
            onOpenSessions={() => go("sessions")}
            onOpenCompare={() => {
              setStatsSegment("compare");
              go("compare");
            }}
            onOpenFriend={handleOpenFriend}
            onMessageFriend={handleMessageFriend}
            onInviteFriend={handleInviteToSession}
          />
        </div>
      </PageWidget>

      <PageWidget page="friends" widget="friendsTabs">
        <div className="friends-panel ui-item-friendsTabs">
          <SubTabs
            ariaLabel={t("friendsPage.sectionsAria")}
            className="friends-hub"
            value={effectiveTab}
            onChange={(tab) => setActiveTab(tab)}
            items={navItems}
          />

          {effectiveTab === "friends" && (
            <div className={["friends-workspace", selectedFriend ? "has-selection" : ""].filter(Boolean).join(" ")}>
              <FriendsRoster
                friends={controller.friends}
                circles={controller.circles}
                invitations={controller.invitations}
                selectedFriendId={selectedFriendId}
                filter={rosterFilter}
                onFilterChange={setRosterFilter}
                onSelectFriend={setSelectedFriendId}
                onOpenAddModal={() => setShowAddModal(true)}
                onOpenCirclesModal={() => setShowCirclesModal(true)}
                onAcceptInvitation={controller.handleAcceptInvitation}
                onDenyInvitation={controller.handleDenyInvitation}
                onResendRequest={handleResendRequest}
                onCancelRequest={handleCancelRequest}
                onMessageFriend={handleMessageFriend}
                onInviteFriend={handleInviteToSession}
                onCompareFriend={handleCompareFromCard}
                onTogglePin={controller.handleTogglePin}
                onEditNickname={setNicknameModalFriend}
                onToggleBlock={controller.handleToggleBlock}
                onDeleteFriend={controller.handleDeleteFriend}
                onBulkPin={controller.handleBulkPin}
                onBulkUnpin={controller.handleBulkUnpin}
                onBulkBlock={controller.handleBulkBlock}
                onBulkRemove={controller.handleBulkRemove}
              />

              <div className="friends-detail-column">
                {selectedFriend ? (
                  <FriendDetailPane
                    friend={selectedFriend}
                    circles={controller.circles}
                    myGameKeys={controller.myGameKeys}
                    libraryGames={games}
                    sessions={controller.sessions}
                    onBack={() => setSelectedFriendId(null)}
                    onMessage={() => handleMessageFriend(selectedFriend)}
                    onInvite={() => handleInviteToSession(selectedFriend)}
                    onCompare={() => handleCompareFromCard(selectedFriend)}
                    onTogglePin={() => controller.handleTogglePin(selectedFriend.id)}
                    onEditNickname={() => setNicknameModalFriend(selectedFriend)}
                    onToggleBlock={() =>
                      controller.handleToggleBlock(selectedFriend.id, selectedFriend.nickname?.trim() || selectedFriend.name)
                    }
                    onDelete={() =>
                      controller.handleDeleteFriend(
                        selectedFriend.id,
                        selectedFriend.nickname?.trim() || selectedFriend.name
                      )
                    }
                    onOpenCircles={() => setShowCirclesModal(true)}
                    onOpenSession={() => go("sessions")}
                  />
                ) : (
                  <FriendsDigest
                    friends={controller.friends}
                    sessions={controller.sessions}
                    recommendations={controller.recommendations}
                    suggestions={controller.suggestions}
                    dms={controller.dms}
                    profile={controller.profile}
                    invitations={controller.invitations}
                    onAcceptInvitation={controller.handleAcceptInvitation}
                    onDenyInvitation={controller.handleDenyInvitation}
                    onNavigate={go}
                  />
                )}
              </div>
            </div>
          )}

          {effectiveTab === "activity" && (
            <FriendsActivityTab
              friends={controller.friends}
              sessions={controller.sessions}
              recommendations={controller.recommendations}
              suggestions={controller.suggestions}
              profile={controller.profile}
              onNavigateTab={go}
              onSelectCompareFriend={handleCompareById}
              onRefresh={controller.refreshFriendsData}
            />
          )}

          {effectiveTab === "messages" && (
            <FriendsDmsTab
              dms={controller.dms}
              friends={controller.friends}
              profile={controller.profile}
              selectedDmId={selectedDmId}
              selectedDmFriendName={selectedDmFriendName}
              onSelectThread={(threadId, friendName) => {
                setSelectedDmId(threadId);
                setSelectedDmFriendName(friendName);
                controller.resetUnseen("dms");
              }}
              onSendMessage={(threadId, text, attachments) =>
                void controller.handleSendDmMessage(threadId, text, selectedDmFriendName, attachments)
              }
              onReactMessage={(threadId, messageId, emoji) =>
                void controller.handleReactDmMessage(threadId, messageId, emoji)
              }
              readReceiptsEnabled={dmReadReceipts}
              onTogglePinMessage={(threadId, messageId) =>
                void controller.handleTogglePinDmMessage(threadId, messageId)
              }
              onDeleteMessage={(threadId, messageId) =>
                void controller.handleDeleteDmMessage(threadId, messageId)
              }
              onDeleteThread={(threadId) => {
                setSelectedDmId(null);
                void controller.handleDeleteDmThread(threadId);
              }}
              onCompareFriend={handleCompareFromCard}
            />
          )}

          {effectiveTab === "sessions" && (
            <FriendsSessionsTab
              sessions={controller.sessions}
              profile={controller.profile}
              friends={controller.friends}
              libraryGames={games}
              prefillInvite={pendingSessionInvite}
              onPrefillConsumed={() => setPendingSessionInvite(null)}
              openCreateSignal={createSessionSignal}
              onRsvp={(sessionId, status) => void controller.handleRsvp(sessionId, status)}
              onCreateSession={(session) => void controller.handleCreateSession(session)}
              onEditSession={(sessionId, session) => void controller.handleEditSession(sessionId, session)}
              onDeleteSession={(sessionId) => void controller.handleDeleteSession(sessionId)}
              onVotePoll={(sessionId, optionId) => void controller.handleVotePoll(sessionId, optionId)}
              onFinalizePoll={(sessionId, optionId) => void controller.handleFinalizePoll(sessionId, optionId)}
              onSetRole={(sessionId, name, role) => void controller.handleSetSessionRole(sessionId, name, role)}
              onAddGuest={(sessionId, name) => void controller.handleAddSessionGuest(sessionId, name)}
              onRemoveGuest={(sessionId, name) => void controller.handleRemoveSessionGuest(sessionId, name)}
              onSetRsvpNote={(sessionId, note) => void controller.handleSetSessionRsvpNote(sessionId, note)}
              onSendMessage={(sessionId, text) => void controller.handleSendSessionMessage(sessionId, text)}
              onTogglePinMessage={(sessionId, messageId) =>
                void controller.handleTogglePinSessionMessage(sessionId, messageId)
              }
              onLaunchGame={launchLibraryGame}
            />
          )}

          {effectiveTab === "play" && (
            <div className="friends-hub-view">
              <div className="friends-hub-bar">
                <SegmentedControl
                  ariaLabel={t("friends.tab.play")}
                  value={playSegment}
                  onChange={setPlaySegment}
                  items={[
                    {
                      id: "recommendations",
                      label: t("friends.tab.recs"),
                      icon: Lightbulb,
                      count: controller.unseenCounts.recs,
                    },
                    {
                      id: "suggestions",
                      label: t("friends.tab.suggestions"),
                      icon: Sparkles,
                      count: controller.unseenCounts.suggestions,
                    },
                  ]}
                />
              </div>

              {playSegment === "recommendations" ? (
                <FriendsRecsTab
                  recommendations={controller.recommendations}
                  profile={controller.profile}
                  friends={controller.friends}
                  libraryGames={games}
                  wishlistGames={controller.wishlist}
                  onReact={(recId, kind) => void controller.handleReactRec(recId, kind)}
                  onToggleWantToPlay={(recId) => void controller.handleToggleWantToPlay(recId)}
                  onSetWantToPlay={(ids, want) => void controller.handleSetWantToPlayBulk(ids, want)}
                  onAddComment={(recId, text) => void controller.handleAddRecComment(recId, text)}
                  onCreateRec={(rec) => void controller.handleCreateRec(rec)}
                  onDeleteRec={(recId) => void controller.handleDeleteRec(recId)}
                  onOpenGame={handleOpenGame}
                />
              ) : (
                <FriendsSuggestionsTab
                  suggestions={controller.suggestions}
                  profile={controller.profile}
                  friends={controller.friends}
                  libraryGames={games}
                  wishlistGames={controller.wishlist}
                  prefillShare={pendingShare}
                  onPrefillConsumed={() => setPendingShare(null)}
                  onReact={(suggestionId, kind) => void controller.handleReactSuggestion(suggestionId, kind)}
                  onToggleWishlist={controller.handleToggleWishlistSuggestion}
                  onAddComment={(suggestionId, text) => void controller.handleAddSuggestionComment(suggestionId, text)}
                  onCreateSuggestion={(suggestion) => void controller.handleCreateSuggestion(suggestion)}
                  onDeleteSuggestion={(suggestionId) => void controller.handleDeleteSuggestion(suggestionId)}
                  onOpenGame={handleOpenGame}
                />
              )}
            </div>
          )}

          {effectiveTab === "stats" && (
            <div className="friends-hub-view">
              <div className="friends-hub-bar">
                <SegmentedControl
                  ariaLabel={t("friends.tab.stats")}
                  value={statsSegment}
                  onChange={setStatsSegment}
                  items={[
                    { id: "compare", label: t("friends.tab.compare"), icon: Swords },
                    { id: "leaderboard", label: t("friends.tab.leaderboard"), icon: ListOrdered },
                    { id: "race", label: t("friends.tab.race"), icon: Trophy },
                  ]}
                />
              </div>

              {statsSegment === "compare" && (
                <FriendsCompareTab
                  friends={controller.friends}
                  selfSharedGames={controller.selfSharedGames}
                  selectedFriendId={selectedCompareFriendId}
                  onSelectFriendId={setSelectedCompareFriendId}
                  onLaunchGame={launchLibraryGame}
                />
              )}
              {statsSegment === "leaderboard" && (
                <FriendsLeaderboardTab
                  friends={controller.friends}
                  profile={controller.profile}
                  selfStats={controller.selfStats}
                  selfSharedGames={controller.selfSharedGames}
                  onSelectFriend={handleCompareFromCard}
                  onRefresh={controller.refreshFriendsData}
                />
              )}
              {statsSegment === "race" && (
                <FriendsRaceTab
                  friends={controller.friends}
                  profile={controller.profile}
                  selfSharedGames={controller.selfSharedGames}
                  libraryGames={games}
                  onLaunchGame={launchLibraryGame}
                />
              )}
            </div>
          )}

          {effectiveTab === "profile" && (
            <FriendsProfileTab
              profile={controller.profile}
              setProfile={controller.setProfile}
              selfStats={controller.selfStats}
              libraryGames={games}
              myFriendCode={controller.generatedFriendCode}
              nostrPublicKey={controller.profile.syncId}
              onSaveProfile={(event) => void controller.handleSaveProfile(event)}
              onImageUpload={controller.handleImageUpload}
            />
          )}
        </div>
      </PageWidget>

      <AddFriendModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        myFriendCode={controller.generatedFriendCode}
        nostrPublicKey={controller.profile.syncId}
        friendCodeInput={controller.friendCodeInput}
        onFriendCodeInputChange={controller.setFriendCodeInput}
        decodedFriend={controller.decodedFriend}
        onAddFriend={handleSendRequest}
        pendingRequest={pendingRequest}
        existingFriendName={existingFriendName}
        onResendRequest={() => {
          if (pendingRequest) handleResendRequest(pendingRequest.syncId);
          else if (requestedPubkey) handleResendRequest(requestedPubkey);
        }}
        onCancelRequest={() => {
          if (pendingRequest) handleCancelRequest(pendingRequest.syncId);
          else if (requestedPubkey) handleCancelRequest(requestedPubkey);
        }}
      />

      <FriendsCirclesModal
        isOpen={showCirclesModal}
        onClose={() => setShowCirclesModal(false)}
        circles={controller.circles}
        friends={acceptedFriends}
        onCreateCircle={controller.handleCreateCircle}
        onRenameCircle={controller.handleRenameCircle}
        onDeleteCircle={controller.handleDeleteCircle}
        onToggleFriendCircle={controller.handleToggleFriendCircle}
      />

      <FriendsSyncModal
        isOpen={showSyncModal}
        onClose={() => setShowSyncModal(false)}
        syncStatus={controller.syncStatus}
        friends={controller.friends}
        lastSyncedTime={controller.lastSyncedTime}
        onTriggerSync={() => void controller.performSync(true)}
      />

      <EditNicknameModal
        friend={nicknameModalFriend}
        isOpen={!!nicknameModalFriend}
        onClose={() => setNicknameModalFriend(null)}
        onSave={controller.handleSetNickname}
      />
    </div>
  );
}
