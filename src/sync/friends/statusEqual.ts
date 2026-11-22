import type { FriendsSyncStatus } from "./engine";

/**
 * Structural equality for `FriendsSyncStatus`.
 *
 * The engine rebuilds the status object on every publish/presence/inbox
 * transition — including passes that end up in the same state (a relay re-
 * accept, a heartbeat that reports the same presence). Every such emit used to
 * be a `setStatus` with a fresh object, which re-renders the friends provider
 * and everything under it (`useFriendsSync` consumers). Comparing the visible
 * fields lets the provider drop redundant commits.
 */
export function isSameFriendsSyncStatus(
  a: FriendsSyncStatus,
  b: FriendsSyncStatus,
): boolean {
  if (a === b) return true;
  if (
    a.phase !== b.phase ||
    a.manualSync !== b.manualSync ||
    a.manualSyncFinishedAt !== b.manualSyncFinishedAt ||
    a.lastSyncedAt !== b.lastSyncedAt ||
    a.lastError !== b.lastError ||
    a.pendingPublish !== b.pendingPublish
  ) {
    return false;
  }

  const relaysA = Object.keys(a.relayStatus);
  const relaysB = Object.keys(b.relayStatus);
  if (relaysA.length !== relaysB.length) return false;
  for (const id of relaysA) {
    if (a.relayStatus[id] !== b.relayStatus[id]) return false;
  }

  const peersA = Object.keys(a.peers);
  const peersB = Object.keys(b.peers);
  if (peersA.length !== peersB.length) return false;
  for (const pubkey of peersA) {
    const pa = a.peers[pubkey];
    const pb = b.peers[pubkey];
    if (!pb) return false;
    if (
      pa.lastStateRev !== pb.lastStateRev ||
      pa.lastSeenAt !== pb.lastSeenAt ||
      pa.seenByPeer !== pb.seenByPeer ||
      pa.lastPublishedRev !== pb.lastPublishedRev
    ) {
      return false;
    }
    if (pa.presence === pb.presence) continue;
    if (!pa.presence || !pb.presence) return false;
    if (
      pa.presence.status !== pb.presence.status ||
      pa.presence.currentlyPlaying !== pb.presence.currentlyPlaying ||
      pa.presence.lastActive !== pb.presence.lastActive
    ) {
      return false;
    }
  }

  return true;
}
