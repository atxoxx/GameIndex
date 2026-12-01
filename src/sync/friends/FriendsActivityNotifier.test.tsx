import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameSession } from "../../pages/friendsStorage";
import { resetFriendActivityForTest } from "./activityNotifications";

const h = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  pushNotification: vi.fn(),
  sessions: [] as GameSession[],
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}:${Object.values(vars).join(",")}` : key,
  }),
}));
vi.mock("../../utils/reveal", () => ({
  afterShellRevealed: (task: () => void) => {
    void task();
    return () => {};
  },
}));
vi.mock("../../state/notificationStore", () => ({
  pushNotification: h.pushNotification,
}));
vi.mock("../../pages/friendsStorage", () => ({
  loadUserProfile: () => ({ name: "Alice" }),
  loadFriends: () => [],
  loadSessions: () => h.sessions,
  loadRecommendations: () => [],
  loadSuggestions: () => [],
  loadDms: () => [],
  subscribeFriendsDbChange: (callback: () => void) => {
    h.listeners.add(callback);
    return () => h.listeners.delete(callback);
  },
}));

import FriendsActivityNotifier from "./FriendsActivityNotifier";

function fireChange() {
  act(() => {
    h.listeners.forEach((listener) => listener());
  });
}

describe("FriendsActivityNotifier", () => {
  beforeEach(() => {
    resetFriendActivityForTest();
    h.listeners.clear();
    h.sessions = [];
    h.pushNotification.mockClear();
  });

  afterEach(() => cleanup());

  it("primes silently, then pushes new friend sessions to the log", async () => {
    render(<FriendsActivityNotifier />);
    await waitFor(() => expect(h.listeners.size).toBe(1));
    expect(h.pushNotification).not.toHaveBeenCalled();

    h.sessions = [
      {
        id: "s1",
        gameId: "g1",
        gameName: "Hades",
        scheduledAt: "2026-12-01T20:00",
        maxPlayers: 4,
        description: "",
        creatorName: "Bob",
        attendees: [],
        updatedAt: 1,
      },
    ];
    fireChange();

    expect(h.pushNotification).toHaveBeenCalledWith({
      message: "friendsPage.notifNewSession:Bob",
      tone: "info",
      area: "friends",
      detail: "Hades",
      link: { to: "/friends", label: "friends.tab.sessions" },
    });
  });
});
