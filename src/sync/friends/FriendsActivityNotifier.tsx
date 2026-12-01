import { useEffect, useRef } from "react";
import { useLanguage } from "../../context/LanguageContext";
import { pushNotification } from "../../state/notificationStore";
import { afterShellRevealed } from "../../utils/reveal";
import {
  diffFriendActivity,
  type FriendActivityEvent,
  type FriendActivitySnapshot,
} from "./activityNotifications";

type Translate = ReturnType<typeof useLanguage>["t"];

function notificationFor(
  event: FriendActivityEvent,
  t: Translate,
): {
  message: string;
  detail?: string;
  link: { to: string; label: string };
} {
  switch (event.kind) {
    case "message":
      return {
        message: t("friendsPage.notifNewMessage", { name: event.friendName }),
        detail: event.text || undefined,
        link: { to: "/friends", label: t("friends.tab.messages") },
      };
    case "session":
      return {
        message: t("friendsPage.notifNewSession", { name: event.creatorName }),
        detail: event.gameName || undefined,
        link: { to: "/friends", label: t("friends.tab.sessions") },
      };
    case "recommendation":
      return {
        message: t("friendsPage.notifNewRecommendation", {
          name: event.fromName,
        }),
        detail: event.gameName || undefined,
        link: { to: "/friends", label: t("friends.tab.recs") },
      };
    case "suggestion":
      return {
        message: t("friendsPage.notifNewSuggestion", { name: event.fromName }),
        detail: event.gameName || undefined,
        link: { to: "/friends", label: t("friends.tab.suggestions") },
      };
    case "friend-request":
      return {
        message: t("friendsPage.notifNewInvitation", { name: event.name }),
        link: { to: "/friends", label: t("friends.tab.friends") },
      };
  }
}

/**
 * Bridges synced friend activity into the app-wide notification log, so the
 * top-nav bell (and its detail modal) shows messages, sessions, shared games
 * and friend requests even while the Friends page is closed.
 *
 * `friendsStorage` is imported dynamically after the shell is visible: it is
 * the module that pulls in the Nostr stack.
 */
export default function FriendsActivityNotifier() {
  const { t } = useLanguage();
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;

    const start = async () => {
      const storage = await import("../../pages/friendsStorage");
      if (cancelled) return;

      const snapshot = (): FriendActivitySnapshot => ({
        profileName: storage.loadUserProfile().name || "",
        friends: storage.loadFriends(),
        sessions: storage.loadSessions(),
        recommendations: storage.loadRecommendations(),
        suggestions: storage.loadSuggestions(),
        dms: storage.loadDms(),
      });

      const collect = () => {
        for (const event of diffFriendActivity(snapshot())) {
          const { message, detail, link } = notificationFor(
            event,
            tRef.current,
          );
          pushNotification({
            message,
            tone: "info",
            area: "friends",
            detail,
            link,
          });
        }
      };

      // The first pass only primes the baseline; later merges report the new
      // items the sync engine just wrote.
      collect();
      unsubscribe = storage.subscribeFriendsDbChange(collect);
    };

    const cancelReveal = afterShellRevealed(() => {
      void start().catch(() => {
        /* friends sync unavailable in this host — notifications stay empty */
      });
    });

    return () => {
      cancelled = true;
      cancelReveal();
      unsubscribe?.();
    };
  }, []);

  return null;
}
