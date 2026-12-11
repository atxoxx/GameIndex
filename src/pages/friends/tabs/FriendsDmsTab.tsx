import { useState, useMemo, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "../../../context/LanguageContext";
import { useToast } from "../../../context/ToastContext";
import { formatTime } from "../../../utils/localeFormat";
import type { DmThread, Friend, UserProfile, DmAttachment } from "../friendsTypes";
import { visibleMessages, startDmThreadId } from "../../friendsStorage";
import { asPeerPubkey, peerPubkeyForThread } from "../friendsSyncHelpers";
import { pendingPeerLabel } from "../friendsSyncPresentation";
import {
  displayName,
  getInitials,
  getProceduralAvatarStyle,
  isOnline,
  formatLastSeen,
  fileToImageAttachment,
  MessageIcon,
  SendIcon,
  PinIcon,
  TrashIcon,
  CompareIcon,
  PaperclipIcon,
  SmileIcon,
  XIcon,
} from "../friendsUtils";
import { Button, Select } from "../../../components/ui";

const DM_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🔥"];

interface FriendsDmsTabProps {
  dms: DmThread[];
  friends: Friend[];
  profile: UserProfile;
  selectedDmId: string | null;
  selectedDmFriendName: string;
  readReceiptsEnabled: boolean;
  onSelectThread: (threadId: string, friendName: string) => void;
  onSendMessage: (threadId: string, text: string, attachments?: DmAttachment[]) => void;
  onReactMessage: (threadId: string, messageId: string, emoji: string) => void;
  onTogglePinMessage: (threadId: string, messageId: string) => void;
  onDeleteMessage: (threadId: string, messageId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onCompareFriend?: (friend: Friend) => void;
}

export default function FriendsDmsTab({
  dms,
  friends,
  profile,
  selectedDmId,
  selectedDmFriendName,
  readReceiptsEnabled,
  onSelectThread,
  onSendMessage,
  onReactMessage,
  onTogglePinMessage,
  onDeleteMessage,
  onDeleteThread,
  onCompareFriend,
}: FriendsDmsTabProps) {
  const { t, language } = useLanguage();
  const { showToast } = useToast();
  const [threadSearch, setThreadSearch] = useState("");
  const [threadSort, setThreadSort] = useState<"newest" | "oldest">("newest");
  const [msgSearch, setMsgSearch] = useState("");
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [newChatFriendId, setNewChatFriendId] = useState("");
  const [reactingToMsg, setReactingToMsg] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [pendingAttachment, setPendingAttachment] = useState<DmAttachment | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);

  // Threads are re-keyed onto the pair's pubkeys by the sync engine, so a
  // thread is resolved through `peerPubkeyForThread` and the friend's
  // `syncId`; the display name is only a fallback for legacy threads.
  const peerForThread = (thread: DmThread | null | undefined): string | null =>
    thread
      ? peerPubkeyForThread(thread, friends, {
          myPubkey: profile.syncId,
          myName: profile.name,
        })
      : null;

  const friendForThread = (thread: DmThread | null | undefined): Friend | null => {
    if (!thread) return null;
    const peer = peerForThread(thread);
    if (peer) return friends.find((f) => asPeerPubkey(f.syncId) === peer) ?? null;
    return friends.find((f) => thread.participants.includes(f.name)) ?? null;
  };

  const threadLabel = (thread: DmThread): string => {
    const friend = friendForThread(thread);
    if (friend) return displayName(friend);
    const peer = peerForThread(thread);
    const other = thread.participants.find((p) => p !== profile.name && p !== profile.syncId);
    return pendingPeerLabel(other ?? undefined, peer ?? other ?? undefined);
  };

  // Active thread calculation
  const activeThread = useMemo(() => {
    if (!selectedDmId) return null;
    const thread = dms.find((t) => t.id === selectedDmId);
    return thread && !thread.deleted ? thread : null;
  }, [dms, selectedDmId]);

  // Friend details for active conversation
  const activeFriend = useMemo(() => {
    const fromThread = friendForThread(activeThread);
    if (fromThread) return fromThread;
    return friends.find((f) => f.name === selectedDmFriendName) || null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friends, selectedDmFriendName, activeThread]);

  // Scroll to bottom when messages update (unless jumping to a search hit).
  useEffect(() => {
    if (msgSearch.trim()) return;
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeThread?.messages?.length, selectedDmId]);

  // Jump to + highlight the first message matching the in-thread search.
  useEffect(() => {
    const q = msgSearch.trim().toLowerCase();
    if (!q || !activeThread) {
      setHighlightedMsgId(null);
      return;
    }
    const match = visibleMessages(activeThread.messages).find((m) =>
      (m.text || "").toLowerCase().includes(q)
    );
    if (!match) {
      setHighlightedMsgId(null);
      return;
    }
    setHighlightedMsgId(match.id);
    const raf = window.requestAnimationFrame(() => {
      const el = chatScrollRef.current?.querySelector<HTMLElement>(
        `[data-dm-msg="${match.id}"]`
      );
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [msgSearch, activeThread]);

  // Filter threads
  const filteredThreads = useMemo(() => {
    let list = [...dms].filter((t) => !t.deleted);
    if (threadSearch.trim()) {
      const q = threadSearch.toLowerCase().trim();
      list = list.filter((th) => {
        const name = threadLabel(th).toLowerCase();
        const hasMsg = visibleMessages(th.messages).some((m) => (m.text || "").toLowerCase().includes(q));
        return name.includes(q) || hasMsg;
      });
    }
    list.sort((a, b) =>
      threadSort === "newest"
        ? (b.updatedAt || 0) - (a.updatedAt || 0)
        : (a.updatedAt || 0) - (b.updatedAt || 0)
    );
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dms, threadSearch, threadSort, profile.name, friends]);

  const unreadCount = (thread: DmThread): number => {
    const lastRead = Math.max(
      thread.lastReadAt?.[profile.syncId] ?? 0,
      thread.lastReadAt?.[profile.name] ?? 0,
    );
    return visibleMessages(thread.messages).filter((m) => m.author !== profile.name && m.timestamp > lastRead).length;
  };

  // Per-thread row derivations (friend lookup, label, last message, unread
  // scan) run only when the thread/friend data changes — not on composer or
  // search keystrokes, which re-render this tab constantly.
  const threadRows = useMemo(
    () =>
      filteredThreads.map((thread) => {
        const friend = friendForThread(thread);
        return {
          thread,
          friend,
          label: threadLabel(thread),
          lastMsg: visibleMessages(thread.messages).slice(-1)[0],
          online: friend ? isOnline(friend) : false,
          unread: unreadCount(thread),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredThreads, friends, profile.name, profile.syncId],
  );

  const newChatOptions = useMemo(
    () => [
      { value: "", label: `+ ${t("friendsPage.newConversation")}` },
      ...friends
        .filter((f) => !f.blocked)
        .map((f) => ({ value: f.id, label: displayName(f) })),
    ],
    [friends, t],
  );

  const handleSend = () => {
    const text = messageDraft.trim();
    if ((!text && !pendingAttachment) || !selectedDmId) return;
    onSendMessage(selectedDmId, text, pendingAttachment ? [pendingAttachment] : undefined);
    setMessageDraft("");
    setPendingAttachment(null);
  };

  const handleStartNewChat = (friendId: string) => {
    const friend = friends.find((f) => f.id === friendId);
    if (!friend) return;
    const peer = asPeerPubkey(friend.syncId);
    const existing =
      (peer
        ? dms.find((th) => !th.deleted && peerForThread(th) === peer)
        : undefined) ??
      dms.find(
        (th) =>
          !th.deleted &&
          th.participants.includes(profile.name) &&
          th.participants.includes(friend.name)
      );
    // `startDmThreadId` (not the bare deterministic id) so a tombstoned
    // pair thread yields a fresh visible id instead of reopening the
    // deleted thread, whose messages would stay invisible.
    const pairId =
      peer && asPeerPubkey(profile.syncId)
        ? startDmThreadId(asPeerPubkey(profile.syncId) as string, peer, dms)
        : null;
    const tid = existing?.id ?? pairId ?? startDmThreadId(profile.name, friend.name, dms);
    onSelectThread(tid, friend.name);
    setNewChatFriendId("");
  };

  const handlePickAttachment = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void fileToImageAttachment(file).then((att) => {
      if (att) setPendingAttachment(att);
      else showToast(t("friendsPage.attachFailed"), "error");
    });
  };

  const messages = useMemo(() => visibleMessages(activeThread?.messages), [activeThread]);
  const pinnedMessages = useMemo(() => messages.filter((m) => m.pinned), [messages]);
  const regularMessages = useMemo(() => messages.filter((m) => !m.pinned), [messages]);
  const otherPeer = peerForThread(activeThread);
  const friendReadAt = Math.max(
    activeThread?.lastReadAt?.[otherPeer ?? ""] ?? 0,
    activeThread?.lastReadAt?.[activeFriend?.name ?? ""] ?? 0,
  );
  const activeDisplayName = activeFriend
    ? displayName(activeFriend)
    : selectedDmFriendName || pendingPeerLabel(undefined, otherPeer ?? undefined);

  return (
    <div className="friends-dms-section">
      {/* Left Sidebar: Threads List */}
      <div className="dms-threads-sidebar">
        <div className="dms-threads-head">
          <h3 className="dms-threads-title">
            <MessageIcon /> {t("friends.tab.messages")}
          </h3>

          <div className="dms-new-chat-picker">
            <Select
              className="dms-new-chat-select ui-select--block"
              value={newChatFriendId}
              aria-label={t("friendsPage.newConversation")}
              onChange={(e) => {
                const val = e.target.value;
                setNewChatFriendId(val);
                if (val) handleStartNewChat(val);
              }}
              options={newChatOptions}
            />
          </div>
        </div>

        <div className="dms-search-wrapper">
          <input
            type="text"
            className="profile-input dms-search-input"
            placeholder={t("friendsPage.searchConversationsPlaceholder")}
            aria-label={t("friendsPage.searchConversationsAria")}
            value={threadSearch}
            onChange={(e) => setThreadSearch(e.target.value)}
          />
          <Select
            className="dms-sort-select"
            size="sm"
            value={threadSort}
            onChange={(e) => setThreadSort(e.target.value as "newest" | "oldest")}
            aria-label={t("friendsPage.sortConversationsAria")}
            options={[
              { value: "newest", label: t("friendsPage.sortNewestFirst") },
              { value: "oldest", label: t("friendsPage.sortOldestFirst") },
            ]}
          />
        </div>

        <div className="dms-threads-list">
          {filteredThreads.length === 0 ? (
            <div className="dms-empty-threads">
              <MessageIcon />
              <p>{t("friendsPage.noConversationsYet")}</p>
            </div>
          ) : (
            threadRows.map(({ thread, friend, label: friendDisplay, lastMsg, online, unread }) => {
              const isCurr = thread.id === selectedDmId;

              return (
                <div
                  key={thread.id}
                  className={`dm-thread-item${isCurr ? " active" : ""}`}
                  onClick={() => onSelectThread(thread.id, friend?.name ?? friendDisplay)}
                >
                  <div className="dm-thread-avatar-wrapper">
                    {friend?.avatar && friend.avatar.startsWith("data:") ? (
                      <img src={friend.avatar} alt={friendDisplay} className="dm-thread-avatar" loading="lazy" decoding="async" />
                    ) : (
                      <div
                        className="dm-thread-avatar-procedural"
                        style={getProceduralAvatarStyle(friendDisplay)}
                      >
                        {getInitials(friendDisplay)}
                      </div>
                    )}
                    <span className={`dm-presence-dot${online ? " online" : ""}`} />
                  </div>

                  <div className="dm-thread-info">
                    <div className="dm-thread-name-row">
                      <span className="dm-thread-name">{friendDisplay}</span>
                      {lastMsg && (
                        <span className="dm-thread-time">
                          {formatLastSeen(Math.floor(lastMsg.timestamp / 1000), t)}
                        </span>
                      )}
                    </div>
                    <div className="dm-thread-preview">
                      {lastMsg
                        ? `${lastMsg.author === profile.name ? `${t("friendsPage.you")}: ` : ""}${lastMsg.text || "📷"}`
                        : t("friendsPage.startedNewChat")}
                    </div>
                  </div>

                  {unread > 0 && <span className="dm-thread-unread-badge">{unread}</span>}

                  <button
                    type="button"
                    className="dm-thread-delete-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteThread(thread.id);
                    }}
                    aria-label={t("friendsPage.deleteThread")}
                    title={t("friendsPage.deleteThread")}
                  >
                    <TrashIcon />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right Pane: Active Conversation */}
      <div className="dms-conversation-pane">
        {selectedDmId ? (
          <>
            {/* Conversation Header */}
            <div className="dm-conversation-header">
              <div className="dm-conversation-friend-meta">
                {activeFriend?.avatar && activeFriend.avatar.startsWith("data:") ? (
                  <img src={activeFriend.avatar} alt={activeDisplayName} className="dm-header-avatar" loading="lazy" decoding="async" />
                ) : (
                  <div
                    className="dm-header-avatar-procedural"
                    style={getProceduralAvatarStyle(activeDisplayName)}
                  >
                    {getInitials(activeDisplayName)}
                  </div>
                )}
                <div>
                  <h3 className="dm-header-name">{activeDisplayName}</h3>
                  <span className="dm-header-status">
                    {activeFriend && isOnline(activeFriend)
                      ? t("friendsPage.onlineNow")
                      : t("friendsPage.offline")}
                  </span>
                </div>
              </div>

              <div className="dm-header-actions">
                <input
                  type="text"
                  className="profile-input dm-msg-search"
                  placeholder={t("friendsPage.searchInConversationPlaceholder")}
                  aria-label={t("friendsPage.searchInConversationAria")}
                  value={msgSearch}
                  onChange={(e) => setMsgSearch(e.target.value)}
                />
                {msgSearch.trim() && !highlightedMsgId && (
                  <span className="dm-msg-search-status">{t("friendsPage.noMatchInChat")}</span>
                )}
              {activeFriend && onCompareFriend && (<>
                  <Button variant="secondary" size="sm" leftIcon={<CompareIcon />}
                    type="button"
                    onClick={() => onCompareFriend(activeFriend)}
                    title={t("friends.compare")}
                  > {t("friends.compare")} </Button>
                </>)}
              </div>
            </div>

            {/* Pinned Messages Banner */}
            {pinnedMessages.length > 0 && (
              <div className="dm-pinned-messages-tray">
                <span className="dm-pinned-label">
                  <PinIcon /> {t("friends.pinned")}
                </span>
                {pinnedMessages.map((m) => (
                  <div key={m.id} className="dm-pinned-message-item">
                    <span className="dm-pinned-author">{m.author}:</span>
                    <span className="dm-pinned-text">{m.text}</span>
                    <button
                      type="button"
                      className="dm-unpin-btn"
                      onClick={() => onTogglePinMessage(selectedDmId, m.id)}
                      aria-label={t("friends.unpin")}
                      title={t("friends.unpin")}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Message History */}
            <div className="dm-messages-container" ref={chatScrollRef}>
              {messages.length === 0 ? (
                <div className="dm-empty-conversation">
                  <MessageIcon />
                  <p>{t("friendsPage.noMessagesInChat")}</p>
                  <span>{t("friendsPage.sayHelloDesc", { name: activeDisplayName })}</span>
                </div>
              ) : (
                regularMessages.map((msg) => {
                  const isMine = msg.author === profile.name;
                  const reactionEntries = Object.entries(msg.reactions || {});
                  const seen = isMine && readReceiptsEnabled && friendReadAt >= msg.timestamp;
                  return (
                    <div
                      key={msg.id}
                      data-dm-msg={msg.id}
                      className={`dm-message-bubble-row${isMine ? " mine" : " friend"}${highlightedMsgId === msg.id ? " is-search-highlight" : ""}`}
                    >
                      <div className="dm-message-bubble">
                        <div className="dm-message-header">
                          <span className="dm-message-author">{isMine ? t("friendsPage.you") : msg.author}</span>
                          <span className="dm-message-time">
                            {formatTime(msg.timestamp, language, {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>

                        {(msg.attachments || []).map((att) => (
                          <button
                            key={att.id}
                            type="button"
                            className="dm-attachment-thumb"
                            onClick={() => setLightboxUrl(att.dataUrl)}
                            title={att.name}
                          >
                            <img src={att.dataUrl} alt={att.name} loading="lazy" />
                          </button>
                        ))}

                        {msg.text && <div className="dm-message-body">{msg.text}</div>}

                        {reactionEntries.length > 0 && (
                          <div className="dm-message-reactions">
                            {reactionEntries.map(([author, emoji]) => (
                              <span
                                key={author}
                                className={`dm-reaction-chip${author === profile.name ? " mine" : ""}`}
                                title={author}
                              >
                                {emoji}
                              </span>
                            ))}
                          </div>
                        )}

                        {seen && <span className="dm-message-seen">{t("friendsPage.seen")}</span>}

                        <div className="dm-message-actions-hover">
                          <button
                            type="button"
                            className="dm-msg-action-btn"
                            onClick={() => setReactingToMsg(reactingToMsg === msg.id ? null : msg.id)}
                            aria-label={t("friendsPage.reactToMessage")}
                            title={t("friendsPage.reactToMessage")}
                          >
                            <SmileIcon />
                          </button>
                          <button
                            type="button"
                            className="dm-msg-action-btn"
                            onClick={() => onTogglePinMessage(selectedDmId, msg.id)}
                            aria-label={t("friends.pin")}
                            title={t("friends.pin")}
                          >
                            <PinIcon />
                          </button>
                          {isMine && (
                            <button
                              type="button"
                              className="dm-msg-action-btn danger"
                              onClick={() => onDeleteMessage(selectedDmId, msg.id)}
                              aria-label={t("common.delete")}
                              title={t("common.delete")}
                            >
                              <TrashIcon />
                            </button>
                          )}
                        </div>

                        {reactingToMsg === msg.id && (
                          <div className="dm-emoji-picker">
                            {DM_EMOJI.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                className={`dm-emoji-btn${(msg.reactions?.[profile.name] || "") === emoji ? " active" : ""}`}
                                onClick={() => {
                                  onReactMessage(selectedDmId, msg.id, emoji);
                                  setReactingToMsg(null);
                                }}
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Composer */}
            <div className="dm-composer-bar">
              {pendingAttachment && (
                <div className="dm-attachment-preview">
                  <img src={pendingAttachment.dataUrl} alt={pendingAttachment.name} loading="lazy" decoding="async" />
                  <button
                    type="button"
                    className="dm-attachment-preview-remove"
                    onClick={() => setPendingAttachment(null)}
                    title={t("common.clear")}
                    aria-label={t("common.clear")}
                  >
                    <XIcon />
                  </button>
                </div>
              )}
              <input
                ref={attachInputRef}
                type="file"
                accept="image/*"
                className="hidden-file-input"
                onChange={handlePickAttachment}
              />
              <button
                type="button"
                className="dm-attach-btn"
                onClick={() => attachInputRef.current?.click()}
                title={t("friendsPage.sendAttachment")}
                aria-label={t("friendsPage.sendAttachment")}
              >
                <PaperclipIcon />
              </button>
              <input
                type="text"
                className="profile-input dm-composer-input"
                placeholder={t("friendsPage.typeMessagePlaceholder")}
                aria-label={t("friendsPage.typeMessagePlaceholder")}
                value={messageDraft}
                onChange={(e) => setMessageDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSend()}
                autoFocus
              />
              <Button variant="primary" size="md" iconOnly leftIcon={<SendIcon />}
                type="button"
                onClick={handleSend}
                disabled={!messageDraft.trim() && !pendingAttachment}
                title={t("common.send")}
                aria-label={t("common.send")}
               className="dm-send-btn"></Button>
            </div>
          </>
        ) : (
          <div className="dm-no-thread-selected">
            <div className="dm-no-thread-icon">
              <MessageIcon />
            </div>
            <h3>{t("friendsPage.selectConversationTitle")}</h3>
            <p>{t("friendsPage.selectConversationDesc")}</p>
          </div>
        )}
      </div>

      {/* Image Lightbox */}
      {lightboxUrl &&
        createPortal(
          <div className="dm-lightbox" onClick={() => setLightboxUrl(null)}>
            <img src={lightboxUrl} alt="" loading="eager" decoding="async" />
          </div>,
          document.body
        )}
    </div>
  );
}
