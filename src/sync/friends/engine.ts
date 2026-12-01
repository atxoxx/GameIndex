/**
 * Always-on friends sync engine.
 *
 * Owns the network loop only: identity hand-off, the publish queue, the live
 * subscriptions, presence heartbeats and the retry/backoff policy. Every side
 * effect on local data goes through `FriendsSyncAdapter`, and every byte on
 * the wire goes through `RelayPort`, so the whole engine runs against fakes
 * with no network and no Tauri.
 *
 * No React in this file.
 */

import type { Filter } from "nostr-tools/filter";
import type { NostrEvent } from "nostr-tools/pure";

import { yieldToEventLoop } from "../../utils/yieldToEventLoop";
import {
  FRIENDS_SYNC_VERSION,
  buildChatEvent,
  buildPresenceEvent,
  buildStateEvent,
  isNewerSnapshot,
  isStateDTagForMe,
  nextRev,
  normalizePubkey,
  parseRelayEvent,
  presenceDTagFor,
  stateDTagFor,
} from "./protocol";
import type { RelayPort, RelayQueryResult } from "./relay";
import type {
  ChatAcceptEnvelope,
  ChatEnvelope,
  ChatMessageEnvelope,
  ChatReadEnvelope,
  ChatRequestEnvelope,
  EnvelopeBase,
  PresenceEnvelope,
  SeenMap,
  SharedProfile,
  SnapshotEnvelope,
  SnapshotVersion,
} from "./types";

const STREAM_KIND = 30078;
const CHAT_WRAP_KIND = 1059;

/** Renderer-only helper: the engine is also exercised in jsdom, where it is fine. */
function isDocumentHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

/** Coalesce a burst of local mutations into one snapshot publish. */
const PUBLISH_DEBOUNCE_MS = 1500;
/** Never publish two snapshots closer together than this. */
const MIN_PUBLISH_GAP_MS = 5000;
/**
 * Building a per-peer event is secp256k1 ECDH + Schnorr signing + NIP-44
 * encryption. The whole fan-out must never run in one task, so publish loops
 * yield once a slice has spent this long (a single peer can exceed it).
 */
const PUBLISH_SLICE_MS = 12;
/**
 * Inbound events verify signatures and decrypt NIP-44 payloads. A burst (chat
 * catch-up, a relay backlog) is drained in bounded slices so input and paint
 * interleave instead of waiting for the whole batch.
 */
const INBOUND_SLICE_EVENTS = 4;
const INBOUND_SLICE_MS = 8;
/** Per-peer retry schedule after every relay refused the event. */
const RETRY_DELAYS_MS = [2000, 8000, 30000];
const PRESENCE_HEARTBEAT_MS = 60_000;
const INBOX_POLL_MS = 5 * 60_000;
const RESUBSCRIBE_MIN_MS = 1000;
const RESUBSCRIBE_MAX_MS = 60_000;
/**
 * NIP-59 randomizes both the seal and gift-wrap timestamps across the previous
 * two days. Catch-up must cover that whole window plus clock skew; a normal
 * "since last poll" cursor would permanently miss valid messages.
 */
const CHAT_CATCHUP_WINDOW_SECONDS = 2 * 24 * 60 * 60 + 10 * 60;
/** Coalesce recovery work when several relays reconnect together. */
const RECOVERY_DEBOUNCE_MS = 500;
/**
 * How often an unanswered friend request is re-published. A request sent while
 * the peer was offline would otherwise be lost for good, so it is replayed on
 * start and then on this interval until the peer accepts (or is removed or
 * blocked).
 */
const REQUEST_REPLAY_MS = 10 * 60_000;
/** Upper bound on remembered event ids (duplicate suppression). */
const SEEN_EVENT_LIMIT = 1024;

type Timer = ReturnType<typeof setTimeout>;

export type FriendsSyncPhase =
  | "idle"
  | "connecting"
  | "online"
  | "degraded"
  | "offline";

export type RelayHealth = "accepted" | "failed";
/** `idle` means "not checked yet" — the engine seeds every relay with it. */
export type RelayStatus = "idle" | RelayHealth;

/**
 * Progress of the user-initiated pass. `running` is set before any network
 * work so the button can show that something is actually happening.
 */
export type ManualSyncState = "idle" | "running" | "ok" | "partial" | "failed";

export type PeerPresence = {
  status: string;
  currentlyPlaying: string | null;
  lastActive: number;
};

export type PeerSyncState = {
  /** Revision of the last snapshot we applied from this peer. */
  lastStateRev: number | null;
  /** When we last heard anything from them (ms). */
  lastSeenAt: number | null;
  /** The revision of OUR state that their presence envelope reports. */
  seenByPeer: number | null;
  /**
   * The revision of OUR last snapshot successfully published to them, so the
   * UI can tell "sent" (lastPublishedRev set) from "seen" (seenByPeer caught
   * up to it). Null until we have published anything they accepted.
   */
  lastPublishedRev: number | null;
  presence: PeerPresence | null;
};

export type FriendsSyncStatus = {
  phase: FriendsSyncPhase;
  manualSync: ManualSyncState;
  manualSyncFinishedAt: number | null;
  /** Every configured relay, `idle` until a pass reaches it. */
  relayStatus: Record<string, RelayStatus>;
  lastSyncedAt: number | null;
  lastError: string | null;
  pendingPublish: number;
  peers: Record<string, PeerSyncState>;
};

export type FriendsSyncIdentity = {
  pubkey: string;
  privateKey: Uint8Array;
};

export type PeerDirectory = {
  accepted: string[];
  pending: string[];
  blocked: string[];
};

/** A chat envelope without its transport header — the engine stamps that. */
type WithoutEnvelopeHeader<T> = Omit<
  T,
  Exclude<keyof EnvelopeBase, "type">
>;

export type ChatEnvelopeDraft =
  | WithoutEnvelopeHeader<ChatMessageEnvelope>
  | WithoutEnvelopeHeader<ChatReadEnvelope>
  | WithoutEnvelopeHeader<ChatRequestEnvelope>
  | WithoutEnvelopeHeader<ChatAcceptEnvelope>;

/**
 * The bridge between the engine and local data. Implemented over the
 * `friendsStorage` helpers in `adapter.ts`; every method must be synchronous
 * except the ones that persist a merge.
 */
export interface FriendsSyncAdapter {
  /** The authoritative identity, or null while it is still unknown. */
  identity(): FriendsSyncIdentity | null;
  /** Relay set to read from and publish to. */
  relays(): string[];
  /** Current friend graph, split by consent state. */
  peers(): PeerDirectory;
  /** Our own profile as it travels in request envelopes. */
  profile(): SharedProfile;

  buildSnapshot(peerPubkey: string): SnapshotEnvelope;
  applySnapshot(peerPubkey: string, payload: SnapshotEnvelope): void | Promise<void>;

  buildPresence(peerPubkey: string, seen: SeenMap): PresenceEnvelope;
  applyPresence(peerPubkey: string, payload: PresenceEnvelope): void;

  /** Chat envelopes we stored locally but never delivered. */
  pendingChat(peerPubkey: string): ChatEnvelope[];
  applyChat(peerPubkey: string, envelope: ChatEnvelope): void;
  markChatDelivered(peerPubkey: string, envelope: ChatEnvelope): void;

  /** Record an inbound invite (idempotent). */
  incomingRequest(senderPubkey: string, profile: SharedProfile): void;
  /** Record our own outgoing invite. */
  outgoingRequest(pubkey: string): void;
  /** Mutual consent established. */
  acceptPeer(pubkey: string): void;
  removePeer(pubkey: string): void;
  blockPeer(pubkey: string): void;

  isBlocked(pubkey: string): boolean;
  isAccepted(pubkey: string): boolean;
  isPending(pubkey: string): boolean;
  /** True when we asked them and they have not accepted yet. */
  hasOutgoingRequest(pubkey: string): boolean;

  subscribeLocalChanges(cb: () => void): () => void;
  notifyLocalChange(): void;

  /** Library-derived per-game stats; the page owns the library. */
  setSharedGames(provider: (() => SharedGameStatInput[]) | null): void;
}

/** Minimal shape the page pushes in for the shared `games` block. */
export type SharedGameStatInput = {
  id: string;
  name: string;
  playTimeMin: number;
  achievementPercent?: number;
  achievementsUnlocked?: number;
  achievementsTotal?: number;
  genres?: string[];
  platform?: string;
  steamAppId?: number;
  coverUrl?: string;
  lastPlayed?: number;
};

export type FriendsSyncEngineOptions = {
  relay: RelayPort;
  adapter: FriendsSyncAdapter;
  /** Milliseconds, same unit as `Date.now()`. */
  now?: () => number;
  /** 0..1, used for retry jitter. Inject `() => 0` for exact timings. */
  random?: () => number;
};

export type Unsubscribe = () => void;

type PublishJob = {
  key: string;
  peer: string;
  kind: "snapshot" | "presence" | "chat";
  event: NostrEvent;
  /** Snapshot content without the volatile header, for change detection. */
  fingerprint: string;
  rev: number;
  attempts: number;
  timer: Timer | null;
  chat?: ChatEnvelope;
};

/** Best-effort delivery of an already-accepted event to the remaining relays. */
type RelayRepairJob = {
  key: string;
  peer: string;
  kind: PublishJob["kind"];
  event: NostrEvent;
  relays: string[];
  attempts: number;
  timer: Timer | null;
};

/** Bounded set that forgets the oldest id once it is full. */
class SeenEvents {
  private readonly ids = new Set<string>();
  private readonly order: string[] = [];

  constructor(private readonly limit: number) {}

  has(id: string): boolean {
    return this.ids.has(id);
  }

  add(id: string): void {
    if (this.ids.has(id)) return;
    this.ids.add(id);
    this.order.push(id);
    while (this.order.length > this.limit) {
      const evicted = this.order.shift();
      if (evicted !== undefined) this.ids.delete(evicted);
    }
  }

  clear(): void {
    this.ids.clear();
    this.order.length = 0;
  }
}

/**
 * Aggregate relay outcomes for one manual pass.
 *
 * `ok` means every publish was accepted and every query answered by at least
 * one relay, with no relay refusing anywhere. A single refusal downgrades the
 * pass to `partial`; a pass that nothing answered is a failure.
 */
class RelayTally {
  private answered = false;
  private refused = false;

  record(result: { ok: string[]; failed: string[] }): void {
    if (result.ok.length > 0) this.answered = true;
    if (result.failed.length > 0) this.refused = true;
  }

  result(): ManualSyncState {
    if (!this.answered) return "failed";
    return this.refused ? "partial" : "ok";
  }
}

/**
 * Snapshot identity for change detection: everything except the fields the
 * engine stamps on publish. `seen` is excluded too — it rides on the presence
 * envelope and would otherwise force a republish every time a peer acks.
 */
function snapshotFingerprint(envelope: SnapshotEnvelope): string {
  const {
    seen: _seen,
    rev: _rev,
    updatedAt: _updatedAt,
    ...content
  } = envelope;
  return JSON.stringify(content);
}

function streamTagsForMe(
  event: { tags: string[][] },
  myPubkey: string
): boolean {
  const presenceTag = presenceDTagFor(myPubkey);
  return event.tags.some((tag) => {
    if (tag[0] !== "d" || typeof tag[1] !== "string") return false;
    return tag[1] === presenceTag || isStateDTagForMe(tag[1], myPubkey);
  });
}

function toDraft(envelope: ChatEnvelope): ChatEnvelopeDraft {
  const {
    v: _v,
    sender: _sender,
    recipient: _recipient,
    rev: _rev,
    updatedAt: _updatedAt,
    ...draft
  } = envelope;
  return draft as ChatEnvelopeDraft;
}

export class FriendsSyncEngine {
  private readonly relay: RelayPort;
  private readonly adapter: FriendsSyncAdapter;
  private readonly now: () => number;
  private readonly random: () => number;

  private started = false;
  private stopping = false;
  private identity: FriendsSyncIdentity | null = null;

  private phase: FriendsSyncPhase = "idle";
  private manualSync: ManualSyncState = "idle";
  private manualSyncFinishedAt: number | null = null;
  private relayStatus: Record<string, RelayStatus> = {};
  private lastSyncedAt: number | null = null;
  private lastError: string | null = null;

  private accepted = new Set<string>();
  private pending = new Set<string>();
  private blocked = new Set<string>();

  private appliedRevs = new Map<string, SnapshotVersion>();
  private publishedRevs = new Map<string, number>();
  private lastPublishedPayload = new Map<string, string>();
  private seen: SeenMap = {};
  private seenByPeer = new Map<string, number>();
  private peerPresence = new Map<string, PeerPresence>();
  private peerLastSeenAt = new Map<string, number>();

  private readonly dedupe = new SeenEvents(SEEN_EVENT_LIMIT);
  private invited = new Set<string>();

  private publishJobs = new Map<string, PublishJob>();
  private relayRepairJobs = new Map<string, RelayRepairJob>();
  private snapshotQueues = new Map<string, Promise<void>>();
  private publishDebounceTimer: Timer | null = null;
  private gapTimer: Timer | null = null;
  private heartbeatTimer: Timer | null = null;
  private inboxTimer: Timer | null = null;
  private recoveryTimer: Timer | null = null;
  private resubscribeTimer: Timer | null = null;
  private requestReplayTimer: Timer | null = null;
  private resubscribeAttempts = 0;
  private nextSnapshotAt = 0;

  private subscriptions: Array<{ close(): void }> = [];
  private subscriptionPeerKey: string | null = null;
  private unsubscribeLocal: Unsubscribe | null = null;

  /** Inbound relay work waits here so a burst is drained in bounded slices. */
  private readonly inboundQueue: NostrEvent[] = [];
  private inboundDrainPromise: Promise<void> | null = null;

  /** Depth counter: local-change notifications while applying a remote
   *  snapshot must not bounce straight back out as a publish. */
  private applyingRemote = 0;

  private readonly statusSubscribers = new Set<(status: FriendsSyncStatus) => void>();

  constructor(options: FriendsSyncEngineOptions) {
    this.relay = options.relay;
    this.adapter = options.adapter;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
  }

  // ── lifecycle ──────────────────────────────────────────────────────

  start(): void {
    if (this.started) return;
    const identity = this.adapter.identity();
    if (!identity) {
      this.phase = "offline";
      this.lastError = "identity-unavailable";
      this.emit();
      return;
    }

    this.started = true;
    this.stopping = false;
    this.identity = identity;
    this.phase = "connecting";
    this.lastError = null;
    this.resubscribeAttempts = 0;
    this.manualSync = "idle";
    this.manualSyncFinishedAt = null;
    this.lastSyncedAt = null;
    this.subscriptionPeerKey = null;

    this.refreshPeers();
    // Every configured relay is reported from the first render, so the UI can
    // list all of them as "not checked yet" instead of an empty box.
    this.seedRelayStatus();
    // Live coverage must exist before the slower catch-up queries begin.
    this.openSubscriptions();
    this.unsubscribeLocal = this.adapter.subscribeLocalChanges(() => {
      this.onLocalChange();
    });
    this.emit();

    // A request sent while the peer was offline never reached them; replay it
    // now and keep replaying while they have not answered.
    this.replayOutgoingRequests();
    this.scheduleRequestReplay();

    void this.run(() => this.initialSync());
    this.scheduleHeartbeat();
    this.scheduleInboxPoll();
  }

  stop(): void {
    this.stopping = true;
    this.started = false;

    this.closeSubscriptions();
    this.clearTimer("publishDebounce");
    this.clearTimer("gap");
    this.clearTimer("heartbeat");
    this.clearTimer("inbox");
    this.clearTimer("recovery");
    this.clearTimer("resubscribe");
    this.clearTimer("requestReplay");

    this.publishJobs.forEach((job) => {
      if (job.timer) clearTimeout(job.timer);
    });
    this.publishJobs.clear();
    this.relayRepairJobs.forEach((job) => {
      if (job.timer) clearTimeout(job.timer);
    });
    this.relayRepairJobs.clear();
    this.snapshotQueues.clear();
    this.inboundQueue.length = 0;

    this.unsubscribeLocal?.();
    this.unsubscribeLocal = null;

    this.relay.dispose();
    this.identity = null;
    this.accepted.clear();
    this.pending.clear();
    this.blocked.clear();
    this.appliedRevs.clear();
    this.publishedRevs.clear();
    this.lastPublishedPayload.clear();
    this.seen = {};
    this.seenByPeer.clear();
    this.peerPresence.clear();
    this.peerLastSeenAt.clear();
    this.dedupe.clear();
    this.invited.clear();
    this.resubscribeAttempts = 0;
    this.nextSnapshotAt = 0;
    this.applyingRemote = 0;
    this.subscriptionPeerKey = null;
    this.lastSyncedAt = null;
    this.manualSync = "idle";
    this.manualSyncFinishedAt = null;
    this.relayStatus = {};
    this.phase = "idle";
    this.emit();
  }

  /** Re-read the friend graph and push a fresh status to subscribers. */
  refresh(): void {
    if (!this.started) {
      this.emit();
      return;
    }
    this.refreshPeers();
    this.syncSubscriptions();
    this.emit();
  }

  /** Re-arm live coverage and catch up after a hidden/suspended window. */
  resume(): void {
    if (!this.started || this.stopping) return;
    this.openSubscriptions();
    this.scheduleRecovery();
  }

  /**
   * The user's explicit "Sync now": a forced pass that re-reads everything and
   * re-publishes even an unchanged snapshot. It never throws; the outcome
   * lands in `manualSync` and `phase`.
   */
  async syncNow(): Promise<void> {
    if (!this.started || this.stopping) return;

    this.manualSync = "running";
    this.emit();

    let result: ManualSyncState = "failed";
    try {
      result = await this.runManualPass();
    } catch (err) {
      this.noteError(err);
      result = "failed";
    }

    this.manualSync = result;
    this.manualSyncFinishedAt = this.now();
    if (result !== "failed") this.lastSyncedAt = this.now();
    // The outcome is the authority for the phase: the health map may still
    // hold results from an earlier pass that this one just contradicted.
    if (this.started) {
      this.phase =
        result === "ok"
          ? "online"
          : result === "partial"
            ? "degraded"
            : "offline";
    }
    this.emit();
  }

  // ── status ─────────────────────────────────────────────────────────

  getStatus(): FriendsSyncStatus {
    return this.buildStatus();
  }

  subscribeStatus(cb: (status: FriendsSyncStatus) => void): Unsubscribe {
    this.statusSubscribers.add(cb);
    return () => {
      this.statusSubscribers.delete(cb);
    };
  }

  private buildStatus(): FriendsSyncStatus {
    const peers: Record<string, PeerSyncState> = {};
    this.accepted.forEach((pubkey) => {
      const applied = this.appliedRevs.get(pubkey);
      peers[pubkey] = {
        lastStateRev: applied ? applied.rev : null,
        lastSeenAt: this.peerLastSeenAt.get(pubkey) ?? null,
        seenByPeer: this.seenByPeer.get(pubkey) ?? null,
        lastPublishedRev: this.publishedRevs.get(pubkey) ?? null,
        presence: this.peerPresence.get(pubkey) ?? null,
      };
    });
    return {
      phase: this.phase,
      manualSync: this.manualSync,
      manualSyncFinishedAt: this.manualSyncFinishedAt,
      relayStatus: { ...this.relayStatus },
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
      pendingPublish: this.publishJobs.size,
      peers,
    };
  }

  private emit(): void {
    const status = this.buildStatus();
    this.statusSubscribers.forEach((cb) => {
      try {
        cb(status);
      } catch {
        /* a broken subscriber must not break the loop */
      }
    });
  }

  // ── public actions ─────────────────────────────────────────────────

  /** Debounced: republish to every accepted peer after a local mutation. */
  requestPublish(): void {
    if (!this.started || this.stopping) return;
    this.clearTimer("publishDebounce");
    this.publishDebounceTimer = setTimeout(() => {
      this.publishDebounceTimer = null;
      void this.run(() => this.publishChangedPeers());
    }, PUBLISH_DEBOUNCE_MS);
  }

  publishPresence(peer?: string): void {
    if (!this.started) return;
    const targets = peer ? [peer] : Array.from(this.accepted);
    void this.fanOutPresence(targets);
  }

  /**
   * Presence is built (and signed) per peer. Slice the fan-out so a heartbeat
   * with many friends cannot run every ECDH/signature in one task.
   */
  private async fanOutPresence(targets: string[]): Promise<void> {
    let sliceStarted = this.now();
    for (const target of targets) {
      if (!this.started || this.stopping) return;
      this.enqueuePresence(target);
      if (this.now() - sliceStarted >= PUBLISH_SLICE_MS) {
        await yieldToEventLoop();
        sliceStarted = this.now();
      }
    }
  }

  sendChat(peer: string, envelope: ChatEnvelopeDraft): void {
    if (!this.started || !this.identity) return;
    const normalized = normalizePubkey(peer);
    if (!normalized) return;
    if (this.blocked.has(normalized)) return;
    if (!this.accepted.has(normalized) && !this.adapter.isAccepted(normalized)) {
      return;
    }
    this.publishChat(normalized, envelope);
  }

  sendFriendRequest(pubkey: string): void {
    if (!this.started || !this.identity) return;
    const normalized = normalizePubkey(pubkey);
    if (!normalized || this.blocked.has(normalized)) return;
    if (this.accepted.has(normalized) || this.adapter.isAccepted(normalized)) {
      return;
    }
    this.adapter.outgoingRequest(normalized);
    this.pending.add(normalized);
    this.syncSubscriptions();
    this.publishOutgoingRequest(normalized);
    this.scheduleRequestReplay();
    this.emit();
  }

  /**
   * Hands the adapter the library-derived per-game stats. The engine owns the
   * adapter instance, so the React layer registers through here instead of
   * reaching into the adapter it never sees.
   */
  setSharedGames(provider: (() => SharedGameStatInput[]) | null): void {
    this.adapter.setSharedGames(provider);
  }

  /**
   * Re-publish a still-unanswered outgoing request — the UI's explicit "send
   * again". The periodic replay covers the offline case on its own; this is
   * for a user who does not want to wait for the next interval.
   */
  resendRequest(pubkey: string): void {
    if (!this.started || !this.identity) return;
    const normalized = normalizePubkey(pubkey);
    if (!normalized || this.blocked.has(normalized)) return;
    if (this.accepted.has(normalized) || this.adapter.isAccepted(normalized)) {
      return;
    }
    if (!this.adapter.hasOutgoingRequest(normalized)) return;
    this.pending.add(normalized);
    this.syncSubscriptions();
    this.publishOutgoingRequest(normalized);
    this.scheduleRequestReplay();
    this.emit();
  }

  acceptFriend(pubkey: string): void {
    if (!this.started || !this.identity) return;
    const normalized = normalizePubkey(pubkey);
    if (!normalized || this.blocked.has(normalized)) return;

    this.adapter.acceptPeer(normalized);
    this.accepted.add(normalized);
    this.pending.delete(normalized);
    this.syncSubscriptions();
    this.emit();

    // The accept and the first snapshot go out right away: the peer is
    // waiting on exactly this event to flip their own state.
    this.publishChat(normalized, { type: "accept", at: this.now() });
    void this.run(async () => {
      await this.publishSnapshotTo(normalized, true);
      this.enqueuePresence(normalized);
    });
  }

  removePeer(pubkey: string): void {
    const normalized = normalizePubkey(pubkey);
    if (!normalized) return;
    this.adapter.removePeer(normalized);
    this.forgetPeer(normalized);
    this.syncSubscriptions();
    this.emit();
  }

  blockPeer(pubkey: string): void {
    const normalized = normalizePubkey(pubkey);
    if (!normalized) return;
    this.adapter.blockPeer(normalized);
    this.blocked.add(normalized);
    this.forgetPeer(normalized);
    this.syncSubscriptions();
    this.emit();
  }

  // ── internals: peers ───────────────────────────────────────────────

  private refreshPeers(): void {
    const directory = this.adapter.peers();
    this.accepted = new Set(directory.accepted);
    this.pending = new Set(directory.pending);
    this.blocked = new Set(directory.blocked);
    this.blocked.forEach((pubkey) => this.accepted.delete(pubkey));
  }

  private forgetPeer(pubkey: string): void {
    this.accepted.delete(pubkey);
    this.pending.delete(pubkey);
    this.appliedRevs.delete(pubkey);
    this.publishedRevs.delete(pubkey);
    this.lastPublishedPayload.delete(pubkey);
    this.seenByPeer.delete(pubkey);
    this.peerPresence.delete(pubkey);
    this.peerLastSeenAt.delete(pubkey);
    this.snapshotQueues.delete(pubkey);
    delete this.seen[pubkey];
    this.cancelJobsFor(pubkey);
  }

  private cancelJobsFor(pubkey: string): void {
    Array.from(this.publishJobs.values()).forEach((job) => {
      if (job.peer !== pubkey) return;
      this.cancelJob(job.key);
    });
    Array.from(this.relayRepairJobs.values()).forEach((job) => {
      if (job.peer !== pubkey) return;
      this.cancelRepairJob(job.key);
    });
  }

  private cancelJob(key: string): void {
    const job = this.publishJobs.get(key);
    if (!job) return;
    if (job.timer) clearTimeout(job.timer);
    this.publishJobs.delete(key);
    this.cancelRepairJob(`repair:${key}`);
  }

  private onLocalChange(): void {
    if (!this.started || this.stopping) return;
    if (this.applyingRemote > 0) return;
    this.refreshPeers();
    this.syncSubscriptions();
    this.requestPublish();
  }

  private relays(): string[] {
    return this.adapter.relays();
  }

  /** Accepted peers plus peers we invited, whose snapshot confirms consent. */
  private stateAuthors(): string[] {
    const peers = new Set(this.accepted);
    this.pending.forEach((peer) => {
      if (!this.blocked.has(peer) && this.adapter.hasOutgoingRequest(peer)) {
        peers.add(peer);
      }
    });
    return Array.from(peers);
  }

  /**
   * Reports every configured relay up front. Relays already known keep their
   * health; only new ones start as `idle`.
   */
  private seedRelayStatus(): void {
    const seeded: Record<string, RelayStatus> = {};
    this.relays().forEach((relay) => {
      seeded[relay] = this.relayStatus[relay] ?? "idle";
    });
    this.relayStatus = seeded;
  }

  private myPubkey(): string | null {
    return this.identity ? this.identity.pubkey : null;
  }

  // ── internals: sync passes ─────────────────────────────────────────

  private async initialSync(): Promise<void> {
    await this.fetchPeerStates();
    await this.fetchChat();
    await this.publishChangedPeers();
    this.flushPendingChat();
    this.publishPresence();
    this.emit();
  }

  /**
   * The forced pass behind "Sync now". Every read and write is awaited so the
   * outcome is the relays' real answer, not a queued guess.
   */
  private async runManualPass(): Promise<ManualSyncState> {
    const tally = new RelayTally();
    this.refreshPeers();

    await this.fetchPeerStates({ limit: 1, tally });
    await this.fetchChat({ tally });

    const peers = Array.from(this.accepted);
    const pending: Array<Promise<void>> = [];
    let sliceStarted = this.now();
    for (const peer of peers) {
      if (!this.started || this.stopping) break;
      const snapshotJob = this.buildSnapshotJob(peer, true);
      if (snapshotJob) pending.push(this.publishNow(snapshotJob, tally));
      const presenceJob = this.buildPresenceJob(peer);
      if (presenceJob) pending.push(this.publishNow(presenceJob, tally));
      if (this.now() - sliceStarted >= PUBLISH_SLICE_MS) {
        await yieldToEventLoop();
        sliceStarted = this.now();
      }
    }
    await Promise.allSettled(pending);
    this.flushPendingChat();

    return tally.result();
  }

  /** One read, with its per-relay outcome recorded for the pass. */
  private async queryRelays(
    filter: Filter,
    tally?: RelayTally
  ): Promise<RelayQueryResult> {
    const relays = this.relays();
    let result: RelayQueryResult;
    try {
      result = await this.relay.query(relays, filter);
    } catch (err) {
      this.noteError(err);
      result = { events: [], ok: [], failed: relays };
    }
    this.recordRelayHealth(result);
    tally?.record(result);
    if (result.ok.length > 0) this.lastSyncedAt = this.now();
    return result;
  }

  private async fetchPeerStates(
    options: { limit?: number; tally?: RelayTally } = {}
  ): Promise<void> {
    const myPubkey = this.myPubkey();
    if (!myPubkey) return;
    const dTag = stateDTagFor(myPubkey);
    const peers = this.stateAuthors();

    await Promise.allSettled(
      peers.map(async (peer) => {
        const filter: Filter = {
          kinds: [STREAM_KIND],
          authors: [peer],
          "#d": [dTag],
        };
        if (options.limit) filter.limit = options.limit;
        const result = await this.queryRelays(filter, options.tally);
        result.events.forEach((event) => this.enqueueInbound(event));
      })
    );
    // Ordering matters: initial sync publishes after these states are applied.
    await this.flushInbound();
  }

  private async fetchChat(
    options: { tally?: RelayTally } = {}
  ): Promise<void> {
    const myPubkey = this.myPubkey();
    if (!myPubkey) return;
    const since = Math.max(
      0,
      Math.floor(this.now() / 1000) - CHAT_CATCHUP_WINDOW_SECONDS
    );
    const result = await this.queryRelays(
      { kinds: [CHAT_WRAP_KIND], "#p": [myPubkey], since },
      options.tally
    );
    result.events.forEach((event) => this.enqueueInbound(event));
    await this.flushInbound();
  }

  private async pollInbox(): Promise<void> {
    await this.recover();
  }

  /** Catch up missed events and revive durable work after an outage. */
  private async recover(): Promise<void> {
    if (!this.started || this.stopping) return;
    await this.fetchChat();
    this.flushPendingChat();
    await this.publishChangedPeers();
    this.publishPresence();
  }

  private scheduleRecovery(): void {
    if (!this.started || this.stopping || this.recoveryTimer) return;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      void this.run(() => this.recover());
    }, RECOVERY_DEBOUNCE_MS);
  }

  // ── internals: subscriptions ───────────────────────────────────────

  private syncSubscriptions(): void {
    if (!this.started || this.stopping) return;
    const key = this.stateAuthors().sort().join("|");
    if (key === this.subscriptionPeerKey) return;
    this.openSubscriptions();
  }

  private openSubscriptions(): void {
    if (!this.started || this.stopping) return;
    const myPubkey = this.myPubkey();
    if (!myPubkey) return;

    this.closeSubscriptions();
    this.subscriptionPeerKey = this.stateAuthors().sort().join("|");

    const peers = this.stateAuthors();
    if (peers.length > 0) {
      this.subscriptions.push(
        this.relay.subscribe(
          this.relays(),
          [{ kinds: [STREAM_KIND], authors: peers }],
          {
            onEvent: (event) => {
              this.resubscribeAttempts = 0;
              if (!streamTagsForMe(event, myPubkey)) return;
              this.enqueueInbound(event);
            },
            onRelayStatus: (relay, health) =>
              this.recordRelayHealth({
                ok: health === "accepted" ? [relay] : [],
                failed: health === "failed" ? [relay] : [],
              }),
            onClose: (reasons) => this.onSubscriptionClosed(reasons),
          }
        )
      );
    }

    this.subscriptions.push(
      this.relay.subscribe(
        this.relays(),
        [
          {
            kinds: [CHAT_WRAP_KIND],
            "#p": [myPubkey],
          },
        ],
        {
          onEvent: (event) => {
            this.resubscribeAttempts = 0;
            this.enqueueInbound(event);
          },
          onRelayStatus: (relay, health) =>
            this.recordRelayHealth({
              ok: health === "accepted" ? [relay] : [],
              failed: health === "failed" ? [relay] : [],
            }),
          onClose: (reasons) => this.onSubscriptionClosed(reasons),
        }
      )
    );
  }

  private closeSubscriptions(): void {
    const subs = this.subscriptions;
    this.subscriptions = [];
    subs.forEach((sub) => {
      try {
        sub.close();
      } catch {
        /* ignore */
      }
    });
  }

  private onSubscriptionClosed(reasons: string[]): void {
    if (!this.started || this.stopping) return;
    this.lastError = reasons.length > 0 ? reasons.join("; ") : "subscription closed";
    // Every relay dropping at once reports one close per subscription; the
    // backoff must step once per outage, not once per subscription.
    if (!this.resubscribeTimer) this.resubscribeAttempts += 1;
    const delay = Math.min(
      RESUBSCRIBE_MIN_MS * 2 ** (this.resubscribeAttempts - 1),
      RESUBSCRIBE_MAX_MS
    );
    this.clearTimer("resubscribe");
    this.resubscribeTimer = setTimeout(() => {
      this.resubscribeTimer = null;
      void this.run(() => {
        this.openSubscriptions();
      });
    }, delay);
    this.emit();
  }

  // ── internals: inbound events ──────────────────────────────────────

  /**
   * Queue one relay event. Verification and NIP-44 decryption are expensive;
   * a backlog must not be processed inside the WebSocket/catch-up task.
   */
  private enqueueInbound(event: NostrEvent): void {
    this.inboundQueue.push(event);
    this.enqueueInboundDrain();
  }

  /** Wait until the inbound queue (including its yields) is fully applied. */
  private async flushInbound(): Promise<void> {
    while (this.inboundQueue.length > 0 || this.inboundDrainPromise) {
      if (!this.inboundDrainPromise && this.inboundQueue.length > 0) {
        this.enqueueInboundDrain();
      }
      await this.inboundDrainPromise;
    }
  }

  private enqueueInboundDrain(): void {
    if (this.inboundDrainPromise) return;
    // Defer the start by a microtask so everything delivered in this task
    // batches into one slice instead of opening a drain per event.
    this.inboundDrainPromise = Promise.resolve()
      .then(() => this.drainInbound())
      .finally(() => {
        this.inboundDrainPromise = null;
        // A microtask that enqueued while the drain was settling must not be
        // stranded now that no drain owns the queue.
        if (this.inboundQueue.length > 0) this.enqueueInboundDrain();
      });
  }

  private async drainInbound(): Promise<void> {
    let processed = 0;
    let sliceStarted = this.now();
    while (this.inboundQueue.length > 0) {
      if (!this.started || this.stopping) {
        this.inboundQueue.length = 0;
        return;
      }
      const event = this.inboundQueue.shift();
      if (!event) return;
      this.handleEvent(event);
      processed += 1;
      if (this.inboundQueue.length === 0) return;
      if (
        processed >= INBOUND_SLICE_EVENTS ||
        this.now() - sliceStarted >= INBOUND_SLICE_MS
      ) {
        await yieldToEventLoop();
        processed = 0;
        sliceStarted = this.now();
      }
    }
  }

  private handleEvent(event: NostrEvent): void {
    try {
      if (!this.started || this.stopping || !this.identity) return;
      if (this.dedupe.has(event.id)) return;
      this.dedupe.add(event.id);

      const parsed = parseRelayEvent(event, this.identity.privateKey, {
        now: this.now(),
      });
      if ("error" in parsed) return;
      if (this.adapter.isBlocked(parsed.sender)) return;

      if (parsed.kind === "snapshot") {
        void this.run(() => this.queueSnapshot(parsed.sender, parsed.payload));
        return;
      }
      if (parsed.kind === "presence") {
        this.handlePresence(parsed.sender, parsed.payload);
        return;
      }
      void this.run(() => this.handleChat(parsed.sender, parsed.payload));
    } catch (err) {
      this.noteError(err);
    }
  }

  private queueSnapshot(sender: string, payload: SnapshotEnvelope): Promise<void> {
    const previous = this.snapshotQueues.get(sender) ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(() => this.handleSnapshot(sender, payload));
    this.snapshotQueues.set(sender, task);
    void task
      .finally(() => {
        if (this.snapshotQueues.get(sender) === task) {
          this.snapshotQueues.delete(sender);
        }
      })
      .catch(() => {
        /* run() reports the original error */
      });
    return task;
  }

  private async handleSnapshot(
    sender: string,
    payload: SnapshotEnvelope
  ): Promise<void> {
    if (!this.started || this.stopping) return;
    const accepted =
      this.accepted.has(sender) || this.adapter.isAccepted(sender);

    if (!accepted) {
      // A state event only reaches us because the peer considers us a peer,
      // so this is their consent. Ours was given when we asked them, which is
      // why an *outgoing* request (never an inbound invite) auto-accepts.
      if (this.adapter.hasOutgoingRequest(sender)) {
        this.adapter.acceptPeer(sender);
        this.accepted.add(sender);
        this.pending.delete(sender);
        this.syncSubscriptions();
        await this.applyRemoteSnapshot(sender, payload);
        this.publishChat(sender, { type: "accept", at: this.now() });
        await this.run(() => this.publishSnapshotTo(sender, true));
        this.enqueuePresence(sender);
        return;
      }
      this.surfaceInvite(sender, payload.profile);
      return;
    }

    const known = this.appliedRevs.get(sender) ?? null;
    if (!isNewerSnapshot(known, payload)) return;
    await this.applyRemoteSnapshot(sender, payload);
  }

  private async applyRemoteSnapshot(
    sender: string,
    payload: SnapshotEnvelope
  ): Promise<void> {
    this.applyingRemote += 1;
    try {
      await this.adapter.applySnapshot(sender, payload);
    } finally {
      this.applyingRemote -= 1;
    }
    this.appliedRevs.set(sender, { rev: payload.rev, updatedAt: payload.updatedAt });
    this.seen[sender] = payload.rev;
    this.peerLastSeenAt.set(sender, this.now());
    this.lastSyncedAt = this.now();
    this.emit();
  }

  private handlePresence(sender: string, payload: PresenceEnvelope): void {
    if (!this.accepted.has(sender) && !this.adapter.isAccepted(sender)) return;
    const myPubkey = this.myPubkey();
    if (myPubkey) {
      const acked = payload.seen[myPubkey];
      if (typeof acked === "number") this.seenByPeer.set(sender, acked);
    }
    this.peerPresence.set(sender, {
      status: payload.status,
      currentlyPlaying: payload.currentlyPlaying,
      lastActive: payload.lastActive,
    });
    this.peerLastSeenAt.set(sender, this.now());
    try {
      this.adapter.applyPresence(sender, payload);
    } catch (err) {
      this.noteError(err);
    }
    this.emit();
  }

  private async handleChat(sender: string, payload: ChatEnvelope): Promise<void> {
    if (payload.type === "request") {
      if (this.accepted.has(sender) || this.adapter.isAccepted(sender)) return;
      if (this.adapter.hasOutgoingRequest(sender)) {
        this.acceptFriend(sender);
        return;
      }
      this.surfaceInvite(sender, payload.profile);
      return;
    }

    if (payload.type === "accept") {
      if (this.blocked.has(sender)) return;
      this.adapter.acceptPeer(sender);
      this.accepted.add(sender);
      this.pending.delete(sender);
      this.syncSubscriptions();
      this.lastSyncedAt = this.now();
      this.emit();
      await this.run(async () => {
        await this.publishSnapshotTo(sender, true);
        this.enqueuePresence(sender);
      });
      return;
    }

    if (!this.accepted.has(sender) && !this.adapter.isAccepted(sender)) return;
    this.adapter.applyChat(sender, payload);
    this.peerLastSeenAt.set(sender, this.now());
    this.lastSyncedAt = this.now();
    this.emit();
  }

  private surfaceInvite(sender: string, profile: SharedProfile): void {
    if (this.adapter.isBlocked(sender)) return;
    if (this.adapter.isAccepted(sender)) return;
    const alreadyInvited = this.invited.has(sender);
    this.invited.add(sender);
    this.pending.add(sender);
    if (!alreadyInvited) {
      try {
        this.adapter.incomingRequest(sender, profile);
      } catch (err) {
        this.noteError(err);
      }
    }
    this.emit();
  }

  // ── internals: publish queue ───────────────────────────────────────

  private async publishChangedPeers(): Promise<void> {
    if (!this.started || this.stopping) return;
    const myPubkey = this.myPubkey();
    if (!myPubkey) return;

    const wait = this.nextSnapshotAt - this.now();
    if (wait > 0) {
      this.clearTimer("gap");
      this.gapTimer = setTimeout(() => {
        this.gapTimer = null;
        void this.run(() => this.publishChangedPeers());
      }, wait);
      return;
    }

    const peers = Array.from(this.accepted);
    let published = false;
    let sliceStarted = this.now();
    for (const peer of peers) {
      if (!this.started || this.stopping) return;
      published = (await this.publishSnapshotTo(peer, false)) || published;
      if (this.now() - sliceStarted >= PUBLISH_SLICE_MS) {
        await yieldToEventLoop();
        sliceStarted = this.now();
      }
    }
    if (published) this.nextSnapshotAt = this.now() + MIN_PUBLISH_GAP_MS;
  }

  /** Returns true when an event was actually queued for delivery. */
  private async publishSnapshotTo(
    peer: string,
    force: boolean
  ): Promise<boolean> {
    const key = `snapshot:${peer}`;
    if (this.publishJobs.has(key)) return false;
    this.cancelRepairJob(`repair:${key}`);
    const job = this.buildSnapshotJob(peer, force);
    if (!job) return false;
    this.enqueue(job);
    return true;
  }

  /** Builds the snapshot job, or null when there is nothing to publish. */
  private buildSnapshotJob(peer: string, force: boolean): PublishJob | null {
    const myPubkey = this.myPubkey();
    if (!this.started || this.stopping || !myPubkey) return null;
    if (this.blocked.has(peer) || !this.accepted.has(peer)) return null;

    let envelope: SnapshotEnvelope;
    try {
      envelope = this.adapter.buildSnapshot(peer);
    } catch (err) {
      this.noteError(err);
      return null;
    }

    const fingerprint = snapshotFingerprint(envelope);
    if (!force && this.lastPublishedPayload.get(peer) === fingerprint) {
      return null;
    }

    const rev = Math.max(
      nextRev(this.publishedRevs.get(peer)),
      Math.floor(this.now() / 1000)
    );
    const payload: SnapshotEnvelope = {
      ...envelope,
      v: FRIENDS_SYNC_VERSION,
      type: "snapshot",
      sender: myPubkey,
      recipient: peer,
      rev,
      updatedAt: this.now(),
      seen: { ...this.seen },
    };

    let event: PublishJob["event"];
    try {
      event = buildStateEvent({
        senderPrivateKey: this.identity!.privateKey,
        recipientPubkey: peer,
        envelope: payload,
      });
    } catch (err) {
      this.noteError(err);
      return null;
    }

    return {
      key: `snapshot:${peer}`,
      peer,
      kind: "snapshot",
      event,
      fingerprint,
      rev,
      attempts: 0,
      timer: null,
    };
  }

  private enqueuePresence(peer: string): void {
    const job = this.buildPresenceJob(peer);
    if (!job) return;
    // Presence is replaceable: a newer heartbeat supersedes one still
    // waiting in the queue instead of piling up behind it.
    const existing = this.publishJobs.get(job.key);
    if (existing) {
      existing.event = job.event;
      return;
    }
    this.cancelRepairJob(`repair:${job.key}`);
    this.enqueue(job);
  }

  private buildPresenceJob(peer: string): PublishJob | null {
    const myPubkey = this.myPubkey();
    if (!this.started || this.stopping || !myPubkey) return null;
    if (this.blocked.has(peer) || !this.accepted.has(peer)) return null;

    let envelope: PresenceEnvelope;
    try {
      envelope = this.adapter.buildPresence(peer, { ...this.seen });
    } catch (err) {
      this.noteError(err);
      return null;
    }

    const updatedAt = this.now();
    const payload: PresenceEnvelope = {
      ...envelope,
      v: FRIENDS_SYNC_VERSION,
      type: "presence",
      sender: myPubkey,
      recipient: peer,
      rev: Math.floor(updatedAt / 1000),
      updatedAt,
      seen: { ...this.seen },
    };

    let event: PublishJob["event"];
    try {
      event = buildPresenceEvent({
        senderPrivateKey: this.identity!.privateKey,
        recipientPubkey: peer,
        envelope: payload,
      });
    } catch (err) {
      this.noteError(err);
      return null;
    }

    return {
      key: `presence:${peer}`,
      peer,
      kind: "presence",
      event,
      fingerprint: "",
      rev: payload.rev,
      attempts: 0,
      timer: null,
    };
  }

  /**
   * One awaited publish for the manual pass. The background queue cannot
   * report an outcome back to its caller, so a forced pass talks to the
   * relays itself and records what they said. A refusal is left unrecorded,
   * so the normal cycle still retries it later.
   */
  private async publishNow(job: PublishJob, tally: RelayTally): Promise<void> {
    this.cancelJob(job.key);

    let result: { ok: string[]; failed: string[] };
    try {
      result = await this.relay.publish(this.relays(), job.event);
    } catch (err) {
      this.noteError(err);
      result = { ok: [], failed: this.relays() };
    }
    if (!this.started) return;

    this.recordRelayHealth(result);
    tally.record(result);

    if (result.ok.length > 0) {
      if (job.kind === "snapshot") {
        this.lastPublishedPayload.set(job.peer, job.fingerprint);
        this.publishedRevs.set(job.peer, job.rev);
      } else if (job.kind === "chat" && job.chat) {
        try {
          this.adapter.markChatDelivered(job.peer, job.chat);
        } catch (err) {
          this.noteError(err);
        }
      }
    } else {
      this.noteError(
        `every relay refused a ${job.kind} event for ${job.peer.slice(0, 8)}…`
      );
    }
    if (result.ok.length > 0 && result.failed.length > 0) {
      this.scheduleRelayRepair(job, result.failed);
    }
    this.emit();
  }

  private publishChat(peer: string, draft: ChatEnvelopeDraft): void {
    const myPubkey = this.myPubkey();
    if (!this.started || this.stopping || !myPubkey) return;
    if (!this.identity) return;

    const updatedAt = this.now();
    const envelope = {
      ...draft,
      v: FRIENDS_SYNC_VERSION,
      sender: myPubkey,
      recipient: peer,
      rev: Math.max(1, Math.floor(updatedAt / 1000)),
      updatedAt,
    } as ChatEnvelope;

    let event: PublishJob["event"];
    try {
      event = buildChatEvent({
        senderPrivateKey: this.identity.privateKey,
        recipientPubkey: peer,
        envelope,
      });
    } catch (err) {
      this.noteError(err);
      return;
    }

    const id =
      envelope.type === "message"
        ? envelope.id
        : envelope.type === "read"
          ? String(envelope.upTo)
          : String(envelope.at);
    const jobKey = `chat:${peer}:${envelope.type}:${id}`;
    if (this.publishJobs.has(jobKey)) return;

    this.enqueue({
      key: jobKey,
      peer,
      kind: "chat",
      event,
      fingerprint: "",
      rev: envelope.rev,
      attempts: 0,
      timer: null,
      chat: envelope,
    });
  }

  private flushPendingChat(): void {
    Array.from(this.accepted).forEach((peer) => {
      let pending: ChatEnvelope[];
      try {
        pending = this.adapter.pendingChat(peer);
      } catch (err) {
        this.noteError(err);
        return;
      }
      pending.forEach((envelope) => this.publishChat(peer, toDraft(envelope)));
    });
  }

  /** Publishes one friend-request envelope; `at` is what makes it a fresh one. */
  private publishOutgoingRequest(peer: string): void {
    this.publishChat(peer, {
      type: "request",
      profile: this.adapter.profile(),
      at: this.now(),
    });
  }

  /**
   * Peers we asked who still have not answered: pending consent, an outgoing
   * (not incoming) request, not accepted, not blocked. Anything that no longer
   * matches is dropped from `pending` so a stale entry cannot keep the replay
   * loop alive.
   */
  private requestReplayCandidates(): string[] {
    const candidates: string[] = [];
    Array.from(this.pending).forEach((peer) => {
      if (this.accepted.has(peer) || this.blocked.has(peer)) {
        this.pending.delete(peer);
        return;
      }
      if (this.adapter.isAccepted(peer) || this.adapter.isBlocked(peer)) {
        this.pending.delete(peer);
        return;
      }
      if (!this.adapter.hasOutgoingRequest(peer)) {
        this.pending.delete(peer);
        return;
      }
      candidates.push(peer);
    });
    return candidates;
  }

  /** Re-publishes every unanswered request; returns how many went out. */
  private replayOutgoingRequests(): number {
    if (!this.started || this.stopping || !this.identity) return 0;
    const candidates = this.requestReplayCandidates();
    candidates.forEach((peer) => this.publishOutgoingRequest(peer));
    return candidates.length;
  }

  /**
   * The replay loop only stays scheduled while at least one request is still
   * unanswered, so an accepted friend is never re-asked.
   */
  private scheduleRequestReplay(): void {
    if (!this.started || this.stopping) return;
    if (this.requestReplayTimer) return;
    this.requestReplayTimer = setTimeout(() => {
      this.requestReplayTimer = null;
      if (!this.started) return;
      if (this.replayOutgoingRequests() > 0) this.scheduleRequestReplay();
    }, REQUEST_REPLAY_MS);
  }

  private enqueue(job: PublishJob): void {
    this.publishJobs.set(job.key, job);
    this.emit();
    void this.run(() => this.deliverJob(job));
  }

  private async deliverJob(job: PublishJob): Promise<void> {
    const current = this.publishJobs.get(job.key);
    if (!current) return;
    if (!this.started || this.stopping) {
      this.publishJobs.delete(current.key);
      return;
    }

    let result: { ok: string[]; failed: string[] };
    try {
      result = await this.relay.publish(this.relays(), current.event);
    } catch (err) {
      result = { ok: [], failed: this.relays() };
      this.noteError(err);
    }

    if (!this.started) {
      this.publishJobs.delete(current.key);
      return;
    }

    this.recordRelayHealth(result);

    if (result.ok.length > 0) {
      this.publishJobs.delete(current.key);
      if (current.kind === "snapshot") {
        this.lastPublishedPayload.set(current.peer, current.fingerprint);
        this.publishedRevs.set(current.peer, current.rev);
        this.lastSyncedAt = this.now();
      } else if (current.kind === "chat" && current.chat) {
        try {
          this.adapter.markChatDelivered(current.peer, current.chat);
        } catch (err) {
          this.noteError(err);
        }
      }
      if (result.failed.length > 0) {
        this.scheduleRelayRepair(current, result.failed);
      }
      this.emit();
      return;
    }

    if (current.attempts >= RETRY_DELAYS_MS.length) {
      this.publishJobs.delete(current.key);
      this.noteError(
        `every relay refused a ${current.kind} event for ${current.peer.slice(0, 8)}…`
      );
      return;
    }

    const delay =
      RETRY_DELAYS_MS[current.attempts] + Math.floor(this.random() * 250);
    current.attempts += 1;
    if (current.timer) clearTimeout(current.timer);
    current.timer = setTimeout(() => {
      current.timer = null;
      void this.run(() => this.deliverJob(current));
    }, delay);
    this.emit();
  }

  // ── internals: relay fan-out repair ────────────────────────────────

  private scheduleRelayRepair(job: PublishJob, relays: string[]): void {
    if (!this.started || this.stopping || relays.length === 0) return;
    const key = `repair:${job.key}`;
    this.cancelRepairJob(key);
    const repair: RelayRepairJob = {
      key,
      peer: job.peer,
      kind: job.kind,
      event: job.event,
      relays: [...relays],
      attempts: 0,
      timer: null,
    };
    this.relayRepairJobs.set(key, repair);
    void this.run(() => this.deliverRelayRepair(repair));
  }

  private async deliverRelayRepair(job: RelayRepairJob): Promise<void> {
    if (this.relayRepairJobs.get(job.key) !== job) return;
    if (!this.started || this.stopping) {
      this.cancelRepairJob(job.key);
      return;
    }

    let result: { ok: string[]; failed: string[] };
    try {
      result = await this.relay.publish(job.relays, job.event);
    } catch (err) {
      result = { ok: [], failed: [...job.relays] };
      this.noteError(err);
    }
    if (this.relayRepairJobs.get(job.key) !== job) return;

    this.recordRelayHealth(result);
    job.relays = job.relays.filter((relay) => !result.ok.includes(relay));
    if (job.relays.length === 0) {
      this.cancelRepairJob(job.key);
      this.emit();
      return;
    }

    if (job.attempts >= RETRY_DELAYS_MS.length) {
      this.cancelRepairJob(job.key);
      this.noteError(
        `failed to finish ${job.kind} relay fan-out for ${job.peer.slice(0, 8)}…`
      );
      this.emit();
      return;
    }

    const delay =
      RETRY_DELAYS_MS[job.attempts] + Math.floor(this.random() * 250);
    job.attempts += 1;
    job.timer = setTimeout(() => {
      job.timer = null;
      void this.run(() => this.deliverRelayRepair(job));
    }, delay);
    this.emit();
  }

  private cancelRepairJob(key: string): void {
    const job = this.relayRepairJobs.get(key);
    if (!job) return;
    if (job.timer) clearTimeout(job.timer);
    this.relayRepairJobs.delete(key);
  }

  // ── internals: timers, health, errors ──────────────────────────────

  private scheduleHeartbeat(): void {
    this.clearTimer("heartbeat");
    this.heartbeatTimer = setTimeout(() => {
      this.heartbeatTimer = null;
      if (!this.started) return;
      // A minimized/tray window does not need to re-sign and publish presence
      // every minute; the next visible tick catches up (relay state is also
      // refreshed by the inbox poll and manual sync).
      if (!isDocumentHidden()) this.publishPresence();
      this.scheduleHeartbeat();
    }, PRESENCE_HEARTBEAT_MS);
  }

  private scheduleInboxPoll(): void {
    this.clearTimer("inbox");
    this.inboxTimer = setTimeout(() => {
      this.inboxTimer = null;
      if (!this.started) return;
      void this.run(() => this.pollInbox()).then(() => {
        if (this.started) this.scheduleInboxPoll();
      });
    }, INBOX_POLL_MS);
  }

  private clearTimer(
    which:
      | "publishDebounce"
      | "gap"
      | "heartbeat"
      | "inbox"
      | "recovery"
      | "resubscribe"
      | "requestReplay"
  ): void {
    const timer =
      which === "publishDebounce"
        ? this.publishDebounceTimer
        : which === "gap"
          ? this.gapTimer
          : which === "heartbeat"
            ? this.heartbeatTimer
            : which === "inbox"
              ? this.inboxTimer
              : which === "recovery"
                ? this.recoveryTimer
                : which === "resubscribe"
                  ? this.resubscribeTimer
                  : this.requestReplayTimer;
    if (!timer) return;
    clearTimeout(timer);
    if (which === "publishDebounce") this.publishDebounceTimer = null;
    else if (which === "gap") this.gapTimer = null;
    else if (which === "heartbeat") this.heartbeatTimer = null;
    else if (which === "inbox") this.inboxTimer = null;
    else if (which === "recovery") this.recoveryTimer = null;
    else if (which === "resubscribe") this.resubscribeTimer = null;
    else this.requestReplayTimer = null;
  }

  private recordRelayHealth(result: { ok: string[]; failed: string[] }): void {
    if (result.ok.length === 0 && result.failed.length === 0) return;
    const next = { ...this.relayStatus };
    let recovered = false;
    result.ok.forEach((relay) => {
      if (next[relay] === "failed") recovered = true;
      next[relay] = "accepted";
    });
    result.failed.forEach((relay) => {
      next[relay] = "failed";
    });
    this.relayStatus = next;
    this.updatePhase();
    this.emit();
    if (recovered) this.scheduleRecovery();
  }

  private updatePhase(): void {
    // A relay nobody has reached yet says nothing about the phase.
    const health = Object.values(this.relayStatus).filter(
      (value): value is RelayHealth => value !== "idle"
    );
    if (health.length === 0) return;
    const accepted = health.filter((value) => value === "accepted").length;
    this.phase =
      accepted === 0
        ? "offline"
        : accepted === health.length
          ? "online"
          : "degraded";
  }

  private noteError(err: unknown): void {
    this.lastError = err instanceof Error ? err.message : String(err);
    this.emit();
  }

  /** Runs a callback with errors captured into `lastError` instead of thrown. */
  private async run<T>(fn: () => T | Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (err) {
      this.noteError(err);
      return undefined;
    }
  }
}

export function createFriendsSyncEngine(
  options: FriendsSyncEngineOptions
): FriendsSyncEngine {
  return new FriendsSyncEngine(options);
}
