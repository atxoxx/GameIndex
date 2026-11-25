import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  registerCommands: vi.fn(),
  registerTypedCommand: vi.fn(),
  getNostrPrivkey: vi.fn(),
  setNostrPrivkey: vi.fn(),
}));

vi.mock("../ipc", () => ({
  registerCommands: mocks.registerCommands,
  registerTypedCommand: mocks.registerTypedCommand,
}));

vi.mock("../features/friends/store", () => ({
  getNostrPrivkey: mocks.getNostrPrivkey,
  setNostrPrivkey: mocks.setNostrPrivkey,
  loadFriendsDb: vi.fn(),
  saveFriendsDb: vi.fn(),
}));

import { registerFriendsCommands } from "./friends";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("friends identity commands", () => {
  it("registers typed identity handlers and returns their discriminated results", () => {
    const loaded = { status: "error", error: "keychain locked" } as const;
    const saved = { status: "ok" } as const;
    mocks.getNostrPrivkey.mockReturnValue(loaded);
    mocks.setNostrPrivkey.mockReturnValue(saved);

    registerFriendsCommands();

    const loadCall = mocks.registerTypedCommand.mock.calls.find(
      ([name]) => name === "get_friends_nostr_privkey",
    );
    const saveCall = mocks.registerTypedCommand.mock.calls.find(
      ([name]) => name === "set_friends_nostr_privkey",
    );
    expect(loadCall).toBeDefined();
    expect(saveCall).toBeDefined();

    const loadHandler = loadCall![1] as () => unknown;
    const saveHandler = saveCall![1] as (args: { hex: string }) => unknown;
    expect(loadHandler()).toBe(loaded);
    expect(saveHandler({ hex: "a".repeat(64) })).toBe(saved);
    expect(mocks.setNostrPrivkey).toHaveBeenCalledWith("a".repeat(64));
  });
});
