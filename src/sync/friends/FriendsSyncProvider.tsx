/**
 * React surface for the always-on friends sync engine.
 *
 * The engine itself is framework-free; this provider only owns its lifecycle
 * (load lazily, start once the identity is ready, stop on unmount), feeds it
 * the library-derived per-game stats, and republishes status changes into
 * React state.
 *
 * Everything under `src/sync/friends` — and `friendsStorage`, which pulls in
 * nostr-tools — is imported dynamically. Mounting the provider must not put
 * the Nostr stack in the boot bundle, exactly like the friends page chunk.
 * `useGames()` and `useAchievementOverview()` are the only static dependencies:
 * both are already part of the shell, so reading them here costs nothing extra.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useGames } from "../../context/GameContext";
import { useAchievementOverview } from "../../context/AchievementContext";
import { afterShellRevealed } from "../../utils/reveal";
import { createCommitCoalescer, type CommitCoalescer } from "../../utils/coalesce";
import type {
  ChatEnvelopeDraft,
  FriendsSyncEngine,
  FriendsSyncStatus,
  SharedGameStatInput,
} from "./engine";
import { toSharedGameInputs } from "./sharedGames";
import { isSameFriendsSyncStatus } from "./statusEqual";

export type FriendsSyncContextValue = {
  status: FriendsSyncStatus;
  /** Idempotently request background sync boot before the reveal fallback. */
  activate: () => void;
  syncNow: () => void;
  requestPublish: () => void;
  sendChat: (peer: string, envelope: ChatEnvelopeDraft) => void;
  sendFriendRequest: (pubkey: string) => void;
  /** Re-publish our pending request to one peer (the "send again" button). */
  resendRequest: (pubkey: string) => void;
  acceptFriend: (pubkey: string) => void;
  blockPeer: (pubkey: string) => void;
  removePeer: (pubkey: string) => void;
  refresh: () => void;
};

const IDLE_STATUS: FriendsSyncStatus = {
  phase: "idle",
  manualSync: "idle",
  manualSyncFinishedAt: null,
  relayStatus: {},
  lastSyncedAt: null,
  lastError: null,
  pendingPublish: 0,
  peers: {},
};

/** Bounded retries for transient keychain/SQLite boot failures. */
const IDENTITY_RETRY_DELAYS_MS = [250, 1_000, 3_000];

/**
 * One engine per window, created on first mount. The promise (not the
 * instance) is shared so two concurrent mounts cannot build two engines.
 */
let sharedEnginePromise: Promise<FriendsSyncEngine> | null = null;

function loadEngine(): Promise<FriendsSyncEngine> {
  if (!sharedEnginePromise) {
    sharedEnginePromise = Promise.all([
      import("./engine"),
      import("./relay"),
      import("./adapter"),
    ]).then(([engineModule, relayModule, adapterModule]) => {
      return new engineModule.FriendsSyncEngine({
        relay: relayModule.createRelayPort(),
        adapter: adapterModule.createFriendsSyncAdapter(),
      });
    });
  }
  return sharedEnginePromise;
}

const FriendsSyncContext = createContext<FriendsSyncContextValue | null>(null);

let warnedMissingProvider = false;

export function FriendsSyncProvider({ children }: { children: ReactNode }) {
  const { games } = useGames();
  const { summaries } = useAchievementOverview();
  const engineRef = useRef<FriendsSyncEngine | null>(null);
  const activateRef = useRef<() => void>(() => {});
  const activate = useCallback(() => activateRef.current(), []);
  const [status, setStatus] = useState<FriendsSyncStatus>(IDLE_STATUS);

  // The library -> shared-stat mapping is O(library) and the library changes
  // often (enrichment patches), so it is memoized per `games` identity. The
  // engine gets a getter instead of a value: a snapshot published later must
  // read the newest stats without the provider re-registering.
  const sharedGames = useMemo<SharedGameStatInput[]>(
    () => toSharedGameInputs(games, summaries),
    [games, summaries]
  );
  const sharedGamesRef = useRef(sharedGames);
  useEffect(() => {
    sharedGamesRef.current = sharedGames;
  }, [sharedGames]);

  useLayoutEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    let cancelReveal: (() => void) | null = null;
    let commitStatus: CommitCoalescer<FriendsSyncStatus> | null = null;
    let bootPromise: Promise<void> | null = null;

    const boot = async () => {
      const [engine, storage] = await Promise.all([
        loadEngine(),
        import("../../pages/friendsStorage"),
      ]);
      if (cancelled) return;

      engineRef.current = engine;

      // The engine emits a fresh status object for every relay/presence/inbox
      // transition — including ones that end in the same visible state. Coalesce
      // to one commit per frame and drop structurally identical snapshots so a
      // heartbeat storm can't re-render the whole friends subtree.
      commitStatus = createCommitCoalescer<FriendsSyncStatus>(
        (next) => {
          setStatus((prev) =>
            isSameFriendsSyncStatus(prev, next) ? prev : next,
          );
        },
        {},
      );
      unsubscribe = engine.subscribeStatus((next) => commitStatus?.push(next));
      commitStatus.push(engine.getStatus());

      // Registered before start() so the very first snapshot already carries
      // the library instead of an empty `games` block.
      engine.setSharedGames(() => sharedGamesRef.current);

      if (!storage.isNostrIdentityReady()) {
        // A rejected load is not the same as a missing key. Retry transient
        // keychain/SQLite failures, but never let the storage layer mint a new
        // identity to hide the error.
        let identityError: unknown = null;
        for (let attempt = 0; attempt <= IDENTITY_RETRY_DELAYS_MS.length; attempt += 1) {
          try {
            await storage.initNostrKeys();
            identityError = null;
            break;
          } catch (err) {
            identityError = err;
            const delay = IDENTITY_RETRY_DELAYS_MS[attempt];
            if (delay === undefined) break;
            await new Promise<void>((resolve) => setTimeout(resolve, delay));
            if (cancelled) return;
          }
        }
        if (cancelled) return;
        if (!storage.isNostrIdentityReady()) {
          const message =
            identityError instanceof Error
              ? identityError.message
              : identityError
                ? String(identityError)
                : "identity-unavailable";
          setStatus((previous) => ({
            ...previous,
            phase: "offline",
            lastError: message,
          }));
          return;
        }
      }
      if (cancelled || !storage.isNostrIdentityReady()) return;
      engine.start();
    };

    // Scheduled reveal and consumer demand share one boot promise. The engine
    // module promise is shared too, so StrictMode remounts and concurrent
    // activations cannot construct or subscribe duplicate engines.
    const requestBoot = () => {
      if (bootPromise) return bootPromise;
      bootPromise = boot().catch(() => {
        /* a failed chunk load must not break the app shell */
      });
      return bootPromise;
    };
    activateRef.current = requestBoot;

    // Defer the whole boot (three dynamic chunks, the nostr-tools stack, a
    // keychain read and the relay sockets) until the shell has handed off from
    // the native splash and an idle slice is available. Nothing the shell
    // paints needs it: the friends surfaces read the inert context until the
    // engine reports its first status, and the demand-triggered pages load
    // their own chunk. The scheduler also supplies a bounded fallback and a
    // cancel so a window that closes mid-boot never starts relays.
    cancelReveal = afterShellRevealed(requestBoot);

    return () => {
      cancelled = true;
      activateRef.current = () => {};
      cancelReveal?.();
      unsubscribe?.();
      commitStatus?.cancel();
      const engine = engineRef.current;
      engineRef.current = null;
      if (engine) {
        // The engine instance is shared across mounts; drop our library
        // reference so a stopped engine cannot hold the whole library.
        engine.setSharedGames(null);
        engine.stop();
      }
    };
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (!document.hidden) engineRef.current?.resume();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  // A library change is not a friends-database change, so the engine would
  // otherwise only pick the new stats up on its next unrelated publish. Push
  // the getter and ask for one debounced republish; the engine still skips
  // peers whose snapshot fingerprint did not change.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setSharedGames(() => sharedGamesRef.current);
    engine.requestPublish();
  }, [sharedGames]);

  const value = useMemo<FriendsSyncContextValue>(
    () => ({
      status,
      activate,
      syncNow: () => {
        void engineRef.current?.syncNow();
      },
      requestPublish: () => engineRef.current?.requestPublish(),
      sendChat: (peer, envelope) => engineRef.current?.sendChat(peer, envelope),
      sendFriendRequest: (pubkey) =>
        engineRef.current?.sendFriendRequest(pubkey),
      resendRequest: (pubkey) => engineRef.current?.resendRequest(pubkey),
      acceptFriend: (pubkey) => engineRef.current?.acceptFriend(pubkey),
      blockPeer: (pubkey) => engineRef.current?.blockPeer(pubkey),
      removePeer: (pubkey) => engineRef.current?.removePeer(pubkey),
      refresh: () => engineRef.current?.refresh(),
    }),
    [status, activate]
  );

  return (
    <FriendsSyncContext.Provider value={value}>
      {children}
    </FriendsSyncContext.Provider>
  );
}

/**
 * Sync state and actions for any component under `FriendsSyncProvider`.
 * Falls back to an inert value when the provider is missing so a stray render
 * (or an isolated component test) can never crash the app.
 */
export function useFriendsSync(): FriendsSyncContextValue {
  const value = useContext(FriendsSyncContext);
  const activate = value?.activate;
  useEffect(() => {
    activate?.();
  }, [activate]);
  if (!value) {
    if (!warnedMissingProvider) {
      warnedMissingProvider = true;
      console.warn(
        "useFriendsSync used outside FriendsSyncProvider — sync is inert here"
      );
    }
    return inertValue;
  }
  return value;
}

const inertValue: FriendsSyncContextValue = {
  status: IDLE_STATUS,
  activate: () => {},
  syncNow: () => {},
  requestPublish: () => {},
  sendChat: () => {},
  sendFriendRequest: () => {},
  resendRequest: () => {},
  acceptFriend: () => {},
  blockPeer: () => {},
  removePeer: () => {},
  refresh: () => {},
};
