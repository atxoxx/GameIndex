import { beforeEach, describe, expect, it } from "vitest";
import {
  diffFriendActivity,
  resetFriendActivityForTest,
  type FriendActivitySnapshot,
} from "./activityNotifications";
import type {
  DmThread,
  Friend,
  GameRecommendation,
  GameSession,
  GameSuggestion,
} from "../../pages/friendsStorage";

function friend(overrides: Partial<Friend> = {}): Friend {
  return {
    id: "f1",
    name: "Bob",
    avatar: "procedural",
    status: "Offline",
    addedAt: 1,
    syncId: "bob",
    consent: "accepted",
    ...overrides,
  };
}

function session(overrides: Partial<GameSession> = {}): GameSession {
  return {
    id: "s1",
    gameId: "g1",
    gameName: "Hades",
    scheduledAt: "2026-12-01T20:00",
    maxPlayers: 4,
    description: "",
    creatorName: "Bob",
    attendees: [],
    updatedAt: 1,
    ...overrides,
  };
}

function recommendation(
  overrides: Partial<GameRecommendation> = {},
): GameRecommendation {
  return {
    id: "r1",
    gameId: "g2",
    gameName: "Balatro",
    recommendedBy: "Bob",
    recommendedTo: "All Friends",
    reason: "",
    rating: 5,
    comments: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function suggestion(overrides: Partial<GameSuggestion> = {}): GameSuggestion {
  return {
    id: "g1",
    gameId: "g3",
    gameName: "Delta Force",
    note: "",
    suggestedBy: "Bob",
    suggestedTo: "All Friends",
    comments: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function thread(messages: DmThread["messages"]): DmThread {
  return {
    id: "thread-1",
    participants: ["Alice", "Bob"],
    messages,
    updatedAt: 1,
  };
}

function snapshot(
  overrides: Partial<FriendActivitySnapshot> = {},
): FriendActivitySnapshot {
  return {
    profileName: "Alice",
    friends: [friend()],
    sessions: [],
    recommendations: [],
    suggestions: [],
    dms: [],
    ...overrides,
  };
}

describe("diffFriendActivity", () => {
  beforeEach(() => resetFriendActivityForTest());

  it("primes silently on the first read", () => {
    expect(
      diffFriendActivity(
        snapshot({ sessions: [session()], recommendations: [recommendation()] }),
      ),
    ).toEqual([]);
  });

  it("reports a new friend message once and ignores own messages", () => {
    diffFriendActivity(snapshot());
    const events = diffFriendActivity(
      snapshot({
        dms: [
          thread([
            { id: "m1", author: "Alice", text: "hi", timestamp: 1 },
            { id: "m2", author: "Bob", text: "hello", timestamp: 2 },
          ]),
        ],
      }),
    );
    expect(events).toEqual([
      { kind: "message", friendName: "Bob", text: "hello", threadId: "thread-1" },
    ]);
    expect(diffFriendActivity(
      snapshot({
        dms: [
          thread([
            { id: "m1", author: "Alice", text: "hi", timestamp: 1 },
            { id: "m2", author: "Bob", text: "hello", timestamp: 2 },
          ]),
        ],
      }),
    )).toEqual([]);
  });

  it("reports friend sessions and shares but not the user's own", () => {
    diffFriendActivity(snapshot());
    const events = diffFriendActivity(
      snapshot({
        sessions: [session(), session({ id: "s2", creatorName: "Alice" })],
        recommendations: [
          recommendation(),
          recommendation({ id: "r2", recommendedBy: "Alice" }),
        ],
        suggestions: [
          suggestion(),
          suggestion({ id: "g2", suggestedBy: "Alice" }),
        ],
      }),
    );
    expect(events.map((event) => event.kind)).toEqual([
      "session",
      "recommendation",
      "suggestion",
    ]);
  });

  it("reports a friend request only while it is new", () => {
    diffFriendActivity(snapshot());
    const pending = friend({ consent: "pending", incomingRequestAt: 100 });
    const events = diffFriendActivity(snapshot({ friends: [pending] }));
    expect(events).toEqual([{ kind: "friend-request", name: "Bob" }]);
    expect(diffFriendActivity(snapshot({ friends: [pending] }))).toEqual([]);
  });
});
