/**
 * Relay transport for the friends sync engine.
 *
 * A deliberately small surface over `nostr-tools`' `SimplePool`: every
 * round-trip is bounded, per-relay outcomes are reported instead of thrown,
 * and nothing here knows about envelopes, storage or React.
 */

import type { Filter } from "nostr-tools/filter";
import { SimplePool } from "nostr-tools/pool";
import type { NostrEvent } from "nostr-tools/pure";

import { resourceUrlFor } from "./protocol";

/** A stuck relay must never wedge a publish; treat it as failed instead. */
const PUBLISH_TIMEOUT_MS = 10_000;
/** Reads return whatever arrived inside this window. */
const QUERY_TIMEOUT_MS = 8_000;
/** Keep the library's synthetic EOSE from racing our authoritative deadline. */
const QUERY_EOSE_GRACE_MS = 1_000;
const SUBSCRIPTION_CONNECTION_TIMEOUT_MS = 5_000;
const SUBSCRIPTION_RETRY_MIN_MS = 1_000;
const SUBSCRIPTION_RETRY_MAX_MS = 60_000;
/** Live subscriptions should not synthesize an EOSE while sitting idle. */
const LIVE_EOSE_TIMEOUT_MS = 24 * 60 * 60 * 1_000;

export type RelayPublishResult = { ok: string[]; failed: string[] };

/**
 * What one read actually achieved. `ok` and `failed` are per relay, so the
 * caller can tell "the relays answered and had nothing new" (`ok` set, no
 * events) from "nobody answered at all" (every relay in `failed`).
 */
export type RelayQueryResult = {
  events: NostrEvent[];
  ok: string[];
  failed: string[];
};

export type RelaySubscriptionHandlers = {
  onEvent(event: NostrEvent): void;
  onEose?(): void;
  onClose?(reasons: string[]): void;
  onRelayStatus?(relay: string, health: "accepted" | "failed"): void;
};

export interface RelayPort {
  publish(
    relays: string[],
    event: NostrEvent
  ): Promise<{ ok: string[]; failed: string[] }>;
  subscribe(
    relays: string[],
    filters: Filter[],
    handlers: RelaySubscriptionHandlers
  ): { close(): void };
  query(relays: string[], filter: Filter): Promise<RelayQueryResult>;
  /** Close every socket and cancel every reconnect owned by this port. */
  dispose(): void;
}

/**
 * Canonical, de-duplicated websocket URLs. `resourceUrlFor` (from the wire
 * protocol) already rejects non-ws(s) schemes and strips a trailing slash, so
 * the same relay can never be dialled twice under two spellings.
 */
function normalizeRelays(relays: string[]): string[] {
  const urls: string[] = [];
  for (const relay of relays || []) {
    const url = resourceUrlFor(relay);
    if (url && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

type SubscriptionState = {
  url: string;
  filters: Filter[];
  closer: { close(reason?: string): void } | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  attempts: number;
  closed: boolean;
};

export function createRelayPort(): RelayPort {
  // The pool is created on first use: importing this module (or constructing
  // the engine) must not open a socket in a test or a non-Tauri dev build.
  let pool: SimplePool | null = null;
  const activeSubscriptions = new Set<() => void>();
  const getPool = (): SimplePool => {
    if (!pool) {
      pool = new SimplePool({ enablePing: true, enableReconnect: true });
    }
    return pool;
  };

  return {
    publish(relays, event) {
      const urls = normalizeRelays(relays);
      const ok: string[] = [];
      const failed: string[] = [];
      if (urls.length === 0) return Promise.resolve({ ok, failed });

      const outstanding = new Set(urls);
      return new Promise<RelayPublishResult>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // Anything still outstanding hit the ceiling.
          outstanding.forEach((url) => failed.push(url));
          outstanding.clear();
          resolve({ ok, failed });
        };
        const timer = setTimeout(finish, PUBLISH_TIMEOUT_MS);

        try {
          const results = getPool().publish(urls, event, {
            maxWait: PUBLISH_TIMEOUT_MS,
          });
          results.forEach((result, index) => {
            const url = urls[index];
            Promise.resolve(result).then(
              () => {
                if (settled || !outstanding.delete(url)) return;
                ok.push(url);
                if (outstanding.size === 0) finish();
              },
              () => {
                if (settled || !outstanding.delete(url)) return;
                failed.push(url);
                if (outstanding.size === 0) finish();
              }
            );
          });
        } catch {
          finish();
        }
      });
    },

    subscribe(relays, filters, handlers) {
      const urls = normalizeRelays(relays);
      const normalizedFilters = filters || [];
      let closed = false;

      // No relays or no filters: report a close on the next tick so the
      // caller backs off instead of waiting on a subscription that can
      // never deliver.
      if (urls.length === 0 || normalizedFilters.length === 0) {
        const timer = setTimeout(() => {
          if (closed) return;
          closed = true;
          try {
            handlers.onClose?.(["no-relays"]);
          } catch {
            /* ignore */
          }
        }, 0);
        const close = () => {
          closed = true;
          clearTimeout(timer);
        };
        activeSubscriptions.add(close);
        return {
          close: () => {
            activeSubscriptions.delete(close);
            close();
          },
        };
      }

      const states: SubscriptionState[] = urls.map((url) => ({
        url,
        filters: normalizedFilters,
        closer: null,
        retryTimer: null,
        attempts: 0,
        closed: false,
      }));

      const report = (url: string, health: "accepted" | "failed") => {
        try {
          handlers.onRelayStatus?.(url, health);
        } catch {
          /* a broken observer must not break relay supervision */
        }
      };

      const scheduleRetry = (state: SubscriptionState) => {
        if (closed || state.closed || state.retryTimer) return;
        const delay = Math.min(
          SUBSCRIPTION_RETRY_MIN_MS * 2 ** state.attempts,
          SUBSCRIPTION_RETRY_MAX_MS
        );
        state.attempts += 1;
        state.retryTimer = setTimeout(() => {
          state.retryTimer = null;
          void openRelay(state);
        }, delay + Math.floor(Math.random() * 250));
      };

      const openRelay = async (state: SubscriptionState) => {
        if (closed || state.closed) return;
        let relay;
        try {
          relay = await getPool().ensureRelay(state.url, {
            connectionTimeout: SUBSCRIPTION_CONNECTION_TIMEOUT_MS,
          });
        } catch {
          if (closed || state.closed) return;
          report(state.url, "failed");
          scheduleRetry(state);
          return;
        }
        if (closed || state.closed) return;

        try {
          const subscription = relay.subscribe(state.filters, {
            onevent(event) {
              if (closed || state.closed) return;
              report(state.url, "accepted");
              state.attempts = 0;
              try {
                handlers.onEvent(event);
              } catch {
                // A broken handler must not tear down the subscription.
              }
            },
            oneose() {
              if (closed || state.closed) return;
              report(state.url, "accepted");
              state.attempts = 0;
              try {
                handlers.onEose?.();
              } catch {
                /* ignore */
              }
            },
            onclose() {
              if (closed || state.closed) return;
              state.closer = null;
              report(state.url, "failed");
              scheduleRetry(state);
            },
            eoseTimeout: LIVE_EOSE_TIMEOUT_MS,
          });
          state.closer = subscription;
        } catch {
          report(state.url, "failed");
          scheduleRetry(state);
        }
      };

      states.forEach((state) => void openRelay(state));

      const close = () => {
        if (closed) return;
        closed = true;
        states.forEach((state) => {
          state.closed = true;
          if (state.retryTimer) clearTimeout(state.retryTimer);
          state.retryTimer = null;
          try {
            state.closer?.close("closed by client");
          } catch {
            /* ignore */
          }
          state.closer = null;
        });
      };
      activeSubscriptions.add(close);
      return {
        close: () => {
          activeSubscriptions.delete(close);
          close();
        },
      };
    },

    query(relays, filter) {
      const urls = normalizeRelays(relays);
      const events: NostrEvent[] = [];
      const seen = new Set<string>();
      const ok: string[] = [];
      const failed: string[] = [];
      if (urls.length === 0) return Promise.resolve({ events, ok, failed });

      return new Promise<RelayQueryResult>((resolve) => {
        const pending = new Set(urls);
        const closers: Array<{ close(reason?: string): void }> = [];
        let settled = false;

        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          closers.forEach((closer) => {
            try {
              closer.close("closed by client");
            } catch {
              /* ignore */
            }
          });
          // Anything still outstanding never answered inside the window.
          pending.forEach((url) => failed.push(url));
          pending.clear();
          resolve({ events, ok, failed });
        };
        const timer = setTimeout(finish, QUERY_TIMEOUT_MS);

        const settleRelay = (url: string, answered: boolean) => {
          if (settled || !pending.delete(url)) return;
          if (answered) ok.push(url);
          else failed.push(url);
          if (pending.size === 0) finish();
        };

        // One subscription per relay: the pool's shared callbacks cannot say
        // *which* relay answered, and that distinction is the whole point of
        // reporting outcomes.
        urls.forEach((url) => {
          void (async () => {
            let relay;
            try {
              relay = await getPool().ensureRelay(url, {
                connectionTimeout: QUERY_TIMEOUT_MS,
              });
            } catch {
              settleRelay(url, false);
              return;
            }
            if (settled) return;

            let deadline: ReturnType<typeof setTimeout> | null = null;
            try {
              const subscription = relay.subscribe([filter], {
                onevent(event) {
                  if (settled || seen.has(event.id)) return;
                  seen.add(event.id);
                  events.push(event);
                },
                oneose() {
                  if (deadline) clearTimeout(deadline);
                  settleRelay(url, true);
                },
                onclose() {
                  if (deadline) clearTimeout(deadline);
                  settleRelay(url, false);
                },
                // Our deadline below is authoritative. The library must not
                // synthesize an earlier EOSE and turn a timeout into success.
                eoseTimeout: QUERY_TIMEOUT_MS + QUERY_EOSE_GRACE_MS,
              });
              closers.push(subscription);
              if (settled) {
                subscription.close("closed by client");
                return;
              }
              deadline = setTimeout(() => {
                try {
                  subscription.close("query deadline exceeded");
                } catch {
                  /* ignore */
                }
                settleRelay(url, false);
              }, QUERY_TIMEOUT_MS);
            } catch {
              settleRelay(url, false);
            }
          })();
        });
      });
    },

    dispose() {
      activeSubscriptions.forEach((close) => close());
      activeSubscriptions.clear();
      try {
        pool?.destroy();
      } catch {
        /* ignore */
      }
      pool = null;
    },
  };
}
