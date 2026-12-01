/**
 * Cross-device friend activity -> in-app notification log.
 *
 * The sync engine writes merged sessions, messages and shares into
 * `friendsStorage`; this module diffs those collections against the previous
 * read and returns only genuinely new remote items. It never imports
 * `friendsStorage` at runtime (types only), so the shell can load it without
 * the Nostr stack.
 */

import type {
  DmThread,
  Friend,
  GameRecommendation,
  GameSession,
  GameSuggestion,
} from "../../pages/friendsStorage";

export type FriendActivityEvent =
  | { kind: "message"; friendName: string; text: string; threadId: string }
  | { kind: "session"; creatorName: string; gameName: string; sessionId: string }
  | {
      kind: "recommendation";
      fromName: string;
      gameName: string;
      recommendationId: string;
    }
  | {
      kind: "suggestion";
      fromName: string;
      gameName: string;
      suggestionId: string;
    }
  | { kind: "friend-request"; name: string };

export interface FriendActivitySnapshot {
  profileName: string;
  friends: Friend[];
  sessions: GameSession[];
  recommendations: GameRecommendation[];
  suggestions: GameSuggestion[];
  dms: DmThread[];
}

interface KnownActivity {
  sessionIds: Set<string>;
  recommendationIds: Set<string>;
  suggestionIds: Set<string>;
  messageIds: Set<string>;
  /** syncId -> incomingRequestAt already reported. */
  incomingRequests: Map<string, number>;
}

let known: KnownActivity | null = null;

function idsOf(snapshot: FriendActivitySnapshot): KnownActivity {
  const incomingRequests = new Map<string, number>();
  for (const friend of snapshot.friends) {
    if (friend.blocked) continue;
    if (friend.consent !== "pending") continue;
    if (!friend.incomingRequestAt) continue;
    incomingRequests.set(friend.syncId, friend.incomingRequestAt);
  }
  return {
    sessionIds: new Set(snapshot.sessions.map((session) => session.id)),
    recommendationIds: new Set(
      snapshot.recommendations.map((recommendation) => recommendation.id),
    ),
    suggestionIds: new Set(
      snapshot.suggestions.map((suggestion) => suggestion.id),
    ),
    messageIds: new Set(
      snapshot.dms.flatMap((thread) =>
        (thread.messages ?? []).map((message) => message.id),
      ),
    ),
    incomingRequests,
  };
}

/** Test hook: forget the baseline so the next diff primes silently. */
export function resetFriendActivityForTest(): void {
  known = null;
}

/**
 * New remote activity since the previous call. The first call only primes the
 * baseline and returns an empty list, so opening the app never replays history.
 */
export function diffFriendActivity(
  snapshot: FriendActivitySnapshot,
): FriendActivityEvent[] {
  const next = idsOf(snapshot);
  const previous = known;
  known = next;
  if (!previous) return [];

  const events: FriendActivityEvent[] = [];
  const myName = snapshot.profileName;

  for (const session of snapshot.sessions) {
    if (session.deleted) continue;
    if (previous.sessionIds.has(session.id)) continue;
    if (!session.creatorName || session.creatorName === myName) continue;
    events.push({
      kind: "session",
      creatorName: session.creatorName,
      gameName: session.gameName,
      sessionId: session.id,
    });
  }

  for (const recommendation of snapshot.recommendations) {
    if (recommendation.deleted) continue;
    if (previous.recommendationIds.has(recommendation.id)) continue;
    if (recommendation.recommendedBy === myName) continue;
    events.push({
      kind: "recommendation",
      fromName: recommendation.recommendedBy,
      gameName: recommendation.gameName,
      recommendationId: recommendation.id,
    });
  }

  for (const suggestion of snapshot.suggestions) {
    if (suggestion.deleted) continue;
    if (previous.suggestionIds.has(suggestion.id)) continue;
    if (suggestion.suggestedBy === myName) continue;
    events.push({
      kind: "suggestion",
      fromName: suggestion.suggestedBy,
      gameName: suggestion.gameName,
      suggestionId: suggestion.id,
    });
  }

  for (const thread of snapshot.dms) {
    if (thread.deleted) continue;
    const other = (thread.participants || []).find(
      (participant) => participant !== myName,
    );
    const friend = snapshot.friends.find(
      (candidate) =>
        candidate.name === other || candidate.syncId === other,
    );
    const friendName = friend?.name || other || "Friend";
    const fresh = (thread.messages ?? []).filter(
      (message) =>
        !message.deleted &&
        message.author !== myName &&
        !previous.messageIds.has(message.id),
    );
    if (fresh.length === 0) continue;
    const latest = fresh[fresh.length - 1];
    events.push({
      kind: "message",
      friendName,
      text: latest.text || "",
      threadId: thread.id,
    });
  }

  for (const friend of snapshot.friends) {
    if (friend.blocked || friend.consent !== "pending") continue;
    const at = friend.incomingRequestAt;
    if (!at) continue;
    const seen = previous.incomingRequests.get(friend.syncId) ?? 0;
    if (at <= seen) continue;
    events.push({ kind: "friend-request", name: friend.name });
  }

  return events;
}
