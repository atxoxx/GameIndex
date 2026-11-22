import { describe, expect, it } from "vitest";

import type { FriendsSyncStatus } from "./engine";
import { isSameFriendsSyncStatus } from "./statusEqual";

function makeStatus(overrides: Partial<FriendsSyncStatus> = {}): FriendsSyncStatus {
  return {
    phase: "online",
    manualSync: "idle",
    manualSyncFinishedAt: null,
    relayStatus: { "wss://relay.one": "accepted" },
    lastSyncedAt: 1_700_000_000_000,
    lastError: null,
    pendingPublish: 0,
    peers: {
      peerA: {
        lastStateRev: 4,
        lastSeenAt: 1_700_000_000_000,
        seenByPeer: 3,
        lastPublishedRev: 3,
        presence: { status: "playing", currentlyPlaying: "Hades", lastActive: 1_700_000_000_000 },
      },
    },
    ...overrides,
  };
}

describe("isSameFriendsSyncStatus", () => {
  it("treats two structurally identical snapshots as equal", () => {
    expect(isSameFriendsSyncStatus(makeStatus(), makeStatus())).toBe(true);
  });

  it("detects phase, relay, pending and error changes", () => {
    const base = makeStatus();
    expect(isSameFriendsSyncStatus(base, makeStatus({ phase: "offline" }))).toBe(false);
    expect(
      isSameFriendsSyncStatus(base, makeStatus({ relayStatus: { "wss://relay.one": "failed" } })),
    ).toBe(false);
    expect(isSameFriendsSyncStatus(base, makeStatus({ pendingPublish: 2 }))).toBe(false);
    expect(isSameFriendsSyncStatus(base, makeStatus({ lastError: "boom" }))).toBe(false);
  });

  it("detects per-peer presence and sync-revision changes", () => {
    const base = makeStatus();
    const presenceChanged = makeStatus({
      peers: {
        peerA: {
          lastStateRev: 4,
          lastSeenAt: 1_700_000_000_000,
          seenByPeer: 3,
          lastPublishedRev: 3,
          presence: { status: "online", currentlyPlaying: null, lastActive: 1_700_000_100_000 },
        },
      },
    });
    expect(isSameFriendsSyncStatus(base, presenceChanged)).toBe(false);

    const revChanged = makeStatus({
      peers: {
        peerA: {
          lastStateRev: 5,
          lastSeenAt: 1_700_000_000_000,
          seenByPeer: 3,
          lastPublishedRev: 3,
          presence: { status: "playing", currentlyPlaying: "Hades", lastActive: 1_700_000_000_000 },
        },
      },
    });
    expect(isSameFriendsSyncStatus(base, revChanged)).toBe(false);

    const peerAdded = makeStatus({
      peers: {
        ...base.peers,
        peerB: {
          lastStateRev: null,
          lastSeenAt: null,
          seenByPeer: null,
          lastPublishedRev: null,
          presence: null,
        },
      },
    });
    expect(isSameFriendsSyncStatus(base, peerAdded)).toBe(false);
  });
});
