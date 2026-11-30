// @vitest-environment node

import { once } from "node:events";
import type { AddressInfo } from "node:net";

import { matchFilter, type Filter } from "nostr-tools/filter";
import {
  generateSecretKey,
  getPublicKey,
  type NostrEvent,
} from "nostr-tools/pure";
import { WebSocketServer, type WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FriendsSyncEngine,
  type FriendsSyncAdapter,
  type FriendsSyncIdentity,
} from "./engine";
import { buildChatEvent } from "./protocol";
import { createRelayPort } from "./relay";
import type {
  ChatEnvelope,
  PresenceEnvelope,
  SharedProfile,
  SnapshotEnvelope,
} from "./types";

type RelaySubscription = {
  socket: WebSocket;
  id: string;
  filters: Filter[];
};

class LocalNostrRelay {
  readonly events = new Map<string, NostrEvent>();
  readonly subscriptions = new Set<RelaySubscription>();
  private readonly server: WebSocketServer;
  private readonly sockets = new Set<WebSocket>();

  private constructor(server: WebSocketServer) {
    this.server = server;
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => {
        this.sockets.delete(socket);
        this.subscriptions.forEach((subscription) => {
          if (subscription.socket === socket) this.subscriptions.delete(subscription);
        });
      });
      socket.on("message", (raw) => this.handleMessage(socket, String(raw)));
    });
  }

  static async start(): Promise<LocalNostrRelay> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(server, "listening");
    return new LocalNostrRelay(server);
  }

  get url(): string {
    const address = this.server.address() as AddressInfo;
    return `ws://127.0.0.1:${address.port}`;
  }

  closeSubscriptions(): void {
    this.subscriptions.forEach((subscription) => {
      subscription.socket.send(
        JSON.stringify(["CLOSED", subscription.id, "relay restarting"]),
      );
    });
    this.subscriptions.clear();
  }

  async close(): Promise<void> {
    this.sockets.forEach((socket) => socket.terminate());
    this.subscriptions.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private handleMessage(socket: WebSocket, raw: string): void {
    let message: unknown[];
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(message)) return;

    if (message[0] === "REQ") {
      const id = String(message[1]);
      const filters = message.slice(2) as Filter[];
      const subscription = { socket, id, filters };
      this.subscriptions.add(subscription);
      this.events.forEach((event) => {
        if (filters.some((filter) => matchFilter(filter, event))) {
          socket.send(JSON.stringify(["EVENT", id, event]));
        }
      });
      socket.send(JSON.stringify(["EOSE", id]));
      return;
    }

    if (message[0] === "CLOSE") {
      const id = String(message[1]);
      this.subscriptions.forEach((subscription) => {
        if (subscription.socket === socket && subscription.id === id) {
          this.subscriptions.delete(subscription);
        }
      });
      return;
    }

    if (message[0] === "EVENT") {
      const event = message[1] as NostrEvent;
      if (!event || typeof event.id !== "string") return;
      this.events.set(event.id, event);
      socket.send(JSON.stringify(["OK", event.id, true, ""]));
      this.subscriptions.forEach((subscription) => {
        if (
          subscription.socket !== socket &&
          subscription.filters.some((filter) => matchFilter(filter, event))
        ) {
          subscription.socket.send(JSON.stringify(["EVENT", subscription.id, event]));
        }
      });
    }
  }
}

type FakeState = {
  accepted: Set<string>;
  pending: Set<string>;
  outgoing: Set<string>;
  blocked: Set<string>;
  invites: Array<{ peer: string; profile: SharedProfile }>;
  chat: ChatEnvelope[];
  presence: PresenceEnvelope[];
  applied: SnapshotEnvelope[];
};

function createAdapter(
  identity: FriendsSyncIdentity,
  relayUrl: string,
  name: string,
): { adapter: FriendsSyncAdapter; state: FakeState } {
  const state: FakeState = {
    accepted: new Set(),
    pending: new Set(),
    outgoing: new Set(),
    blocked: new Set(),
    invites: [],
    chat: [],
    presence: [],
    applied: [],
  };

  const adapter: FriendsSyncAdapter = {
    identity: () => identity,
    relays: () => [relayUrl],
    peers: () => ({
      accepted: Array.from(state.accepted),
      pending: Array.from(state.pending),
      blocked: Array.from(state.blocked),
    }),
    profile: () => ({ name, status: "Ready" }),
    buildSnapshot: (peer) => ({
      v: 3,
      type: "snapshot",
      sender: identity.pubkey,
      recipient: peer,
      rev: 0,
      updatedAt: 0,
      profile: { name, status: "Ready" },
      friends: Array.from(state.accepted),
      seen: {},
    }),
    applySnapshot: (_peer, payload) => {
      state.applied.push(payload);
    },
    buildPresence: (peer) => ({
      v: 3,
      type: "presence",
      sender: identity.pubkey,
      recipient: peer,
      rev: 0,
      updatedAt: 0,
      status: "Ready",
      currentlyPlaying: null,
      lastActive: Date.now(),
      seen: {},
    }),
    applyPresence: (_peer, payload) => {
      state.presence.push(payload);
    },
    pendingChat: () => [],
    applyChat: (_peer, envelope) => {
      state.chat.push(envelope);
    },
    markChatDelivered: () => {},
    incomingRequest: (peer, profile) => {
      state.pending.add(peer);
      state.invites.push({ peer, profile });
    },
    outgoingRequest: (peer) => {
      state.pending.add(peer);
      state.outgoing.add(peer);
    },
    acceptPeer: (peer) => {
      state.accepted.add(peer);
      state.pending.delete(peer);
      state.outgoing.delete(peer);
    },
    removePeer: (peer) => {
      state.accepted.delete(peer);
      state.pending.delete(peer);
    },
    blockPeer: (peer) => {
      state.blocked.add(peer);
      state.accepted.delete(peer);
      state.pending.delete(peer);
    },
    isBlocked: (peer) => state.blocked.has(peer),
    isAccepted: (peer) => state.accepted.has(peer),
    isPending: (peer) => state.pending.has(peer),
    hasOutgoingRequest: (peer) => state.outgoing.has(peer),
    subscribeLocalChanges: () => () => {},
    notifyLocalChange: () => {},
    setSharedGames: () => {},
  };

  return { adapter, state };
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("condition did not become true");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("Friends sync over a real local Nostr relay", () => {
  let relay: LocalNostrRelay;
  let alice: FriendsSyncEngine;
  let bob: FriendsSyncEngine;
  let aliceIdentity: FriendsSyncIdentity;
  let bobIdentity: FriendsSyncIdentity;
  let aliceAdapter: FriendsSyncAdapter;
  let bobAdapter: FriendsSyncAdapter;
  let aliceState: FakeState;
  let bobState: FakeState;

  beforeEach(async () => {
    relay = await LocalNostrRelay.start();
    const alicePriv = generateSecretKey();
    const bobPriv = generateSecretKey();
    aliceIdentity = { pubkey: getPublicKey(alicePriv), privateKey: alicePriv };
    bobIdentity = { pubkey: getPublicKey(bobPriv), privateKey: bobPriv };
    const aliceFixture = createAdapter(aliceIdentity, relay.url, "Alice");
    const bobFixture = createAdapter(bobIdentity, relay.url, "Bob");
    aliceAdapter = aliceFixture.adapter;
    bobAdapter = bobFixture.adapter;
    aliceState = aliceFixture.state;
    bobState = bobFixture.state;
    alice = new FriendsSyncEngine({
      relay: createRelayPort(),
      adapter: aliceAdapter,
      random: () => 0,
    });
    bob = new FriendsSyncEngine({
      relay: createRelayPort(),
      adapter: bobAdapter,
      random: () => 0,
    });
  });

  afterEach(async () => {
    alice?.stop();
    bob?.stop();
    vi.restoreAllMocks();
    await relay?.close();
  });

  it("connects, accepts, delivers chat/presence, and recovers closed subscriptions", { timeout: 30_000 }, async () => {
    alice.start();
    bob.start();
    await waitUntil(() => relay.subscriptions.size >= 2);

    alice.sendFriendRequest(bobIdentity.pubkey);
    await waitUntil(() => relay.events.size > 0);
    await waitUntil(() => bobState.invites.length === 1);

    bob.acceptFriend(aliceIdentity.pubkey);
    await waitUntil(() => aliceState.accepted.has(bobIdentity.pubkey));
    await waitUntil(() => bobState.accepted.has(aliceIdentity.pubkey));

    alice.sendChat(bobIdentity.pubkey, {
      type: "message",
      id: "integration-message",
      threadId: "dm_pair",
      body: "hello over a real relay",
      sentAt: Date.now(),
    });
    await waitUntil(() =>
      bobState.chat.some(
        (envelope) => envelope.type === "message" && envelope.id === "integration-message",
      ),
    );

    alice.publishPresence();
    await waitUntil(() => bobState.presence.length > 0);

    relay.closeSubscriptions();
    await waitUntil(() => relay.subscriptions.size >= 4);
    const presenceBefore = bobState.presence.length;
    alice.publishPresence();
    await waitUntil(() => bobState.presence.length > presenceBefore);
  });

  it("recovers a valid NIP-59 message with a backdated outer timestamp after restart", { timeout: 30_000 }, async () => {
    aliceAdapter.acceptPeer(bobIdentity.pubkey);
    bobAdapter.acceptPeer(aliceIdentity.pubkey);
    alice.start();
    bob.start();
    await waitUntil(() => relay.subscriptions.size >= 4);
    bob.stop();

    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now - 46 * 60 * 60 * 1000);
    const event = buildChatEvent({
      senderPrivateKey: aliceIdentity.privateKey,
      recipientPubkey: bobIdentity.pubkey,
      envelope: {
        v: 3,
        type: "message",
        sender: aliceIdentity.pubkey,
        recipient: bobIdentity.pubkey,
        rev: 1,
        updatedAt: now,
        id: "backdated-message",
        threadId: "dm_pair",
        body: "recovered from the NIP-59 window",
        sentAt: now,
      },
    });
    vi.restoreAllMocks();
    expect(event.created_at).toBeLessThan(now / 1000 - 45 * 60 * 60);

    const publisher = createRelayPort();
    const result = await publisher.publish([relay.url], event);
    publisher.dispose();
    expect(result.ok).toEqual([relay.url]);

    bob.start();
    await waitUntil(() =>
      bobState.chat.some(
        (envelope) => envelope.type === "message" && envelope.id === "backdated-message",
      ),
    );
  });
});
