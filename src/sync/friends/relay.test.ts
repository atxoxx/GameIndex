import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  pool: null as null | {
    ensureRelay: ReturnType<typeof vi.fn>;
    publish: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  },
  poolConstructor: vi.fn(),
}));

vi.mock("nostr-tools/pool", () => ({
  SimplePool: vi.fn(function (this: unknown, options: unknown) {
    mock.poolConstructor(options);
    return mock.pool;
  }),
}));

import { createRelayPort } from "./relay";

type Subscription = {
  filters: unknown[];
  handlers: {
    onevent: (event: unknown) => void;
    oneose: () => void;
    onclose: (reason: string) => void;
  };
  closed: boolean;
  close: ReturnType<typeof vi.fn>;
};

type FakeRelay = {
  subscribe: ReturnType<typeof vi.fn>;
  subscriptions: Subscription[];
};

const RELAY_ONE = "wss://relay.one";
const RELAY_TWO = "wss://relay.two";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function fakeRelay(): FakeRelay {
  const subscriptions: Subscription[] = [];
  return {
    subscriptions,
    subscribe: vi.fn((filters: unknown[], handlers: Subscription["handlers"]) => {
      const subscription: Subscription = {
        filters,
        handlers,
        closed: false,
        close: vi.fn(() => {
          if (subscription.closed) return;
          subscription.closed = true;
          handlers.onclose("closed by client");
        }),
      };
      subscriptions.push(subscription);
      return subscription;
    }),
  };
}

describe("createRelayPort", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
    mock.poolConstructor.mockReset();
    mock.pool = {
      ensureRelay: vi.fn(),
      publish: vi.fn(async () => []),
      destroy: vi.fn(),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("enables ping and reconnect when the pool is first used", async () => {
    const relay = fakeRelay();
    mock.pool!.ensureRelay.mockResolvedValue(relay);
    const port = createRelayPort();

    expect(mock.poolConstructor).not.toHaveBeenCalled();
    port.subscribe([RELAY_ONE], [{ kinds: [30078] }], { onEvent: vi.fn() });
    await settle();

    expect(mock.poolConstructor).toHaveBeenCalledWith(
      expect.objectContaining({ enablePing: true, enableReconnect: true }),
    );
    port.dispose();
  });

  it("retries a closed relay without disturbing a healthy relay", async () => {
    const one = fakeRelay();
    const two = fakeRelay();
    mock.pool!.ensureRelay.mockImplementation(async (url: string) =>
      url === RELAY_ONE ? one : two,
    );
    const onEvent = vi.fn();
    const onRelayStatus = vi.fn();
    const onClose = vi.fn();
    const port = createRelayPort();
    const closer = port.subscribe(
      [RELAY_ONE, RELAY_TWO],
      [{ kinds: [30078] }],
      { onEvent, onRelayStatus, onClose },
    );
    await settle();

    one.subscriptions[0].handlers.oneose();
    two.subscriptions[0].handlers.oneose();
    one.subscriptions[0].handlers.onclose("relay closed");

    expect(onRelayStatus).toHaveBeenCalledWith(RELAY_ONE, "failed");
    expect(onClose).not.toHaveBeenCalled();
    expect(two.subscriptions[0].closed).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    await settle();

    expect(one.subscribe).toHaveBeenCalledTimes(2);
    expect(two.subscribe).toHaveBeenCalledTimes(1);
    one.subscriptions[1].handlers.oneose();
    expect(onRelayStatus).toHaveBeenLastCalledWith(RELAY_ONE, "accepted");

    closer.close();
    port.dispose();
  });

  it("reports a close when no valid relay is available", async () => {
    const onClose = vi.fn();
    const port = createRelayPort();
    const closer = port.subscribe([], [{ kinds: [30078] }], { onEvent: vi.fn(), onClose });

    await vi.advanceTimersByTimeAsync(0);

    expect(onClose).toHaveBeenCalledWith(["no-relays"]);
    closer.close();
    port.dispose();
  });

  it("counts a real EOSE as a successful query", async () => {
    const relay = fakeRelay();
    mock.pool!.ensureRelay.mockResolvedValue(relay);
    const port = createRelayPort();
    const pending = port.query([RELAY_ONE], { kinds: [1059] });
    await settle();

    relay.subscriptions[0].handlers.oneose();

    await expect(pending).resolves.toEqual({
      events: [],
      ok: [RELAY_ONE],
      failed: [],
    });
    port.dispose();
  });

  it("counts a premature close as a failed query", async () => {
    const relay = fakeRelay();
    mock.pool!.ensureRelay.mockResolvedValue(relay);
    const port = createRelayPort();
    const pending = port.query([RELAY_ONE], { kinds: [1059] });
    await settle();

    relay.subscriptions[0].handlers.onclose("closed before eose");

    await expect(pending).resolves.toEqual({
      events: [],
      ok: [],
      failed: [RELAY_ONE],
    });
    port.dispose();
  });

  it("does not mistake a late synthetic EOSE for a successful query", async () => {
    const relay = fakeRelay();
    mock.pool!.ensureRelay.mockResolvedValue(relay);
    const port = createRelayPort();
    const pending = port.query([RELAY_ONE], { kinds: [1059] });
    await settle();

    await vi.advanceTimersByTimeAsync(8000);
    relay.subscriptions[0].handlers.oneose();

    await expect(pending).resolves.toEqual({
      events: [],
      ok: [],
      failed: [RELAY_ONE],
    });
    port.dispose();
  });

  it("disposes the pool and allows a later use to create a fresh one", async () => {
    const relay = fakeRelay();
    mock.pool!.ensureRelay.mockResolvedValue(relay);
    const port = createRelayPort();

    port.subscribe([RELAY_ONE], [{ kinds: [30078] }], { onEvent: vi.fn() });
    await settle();
    port.dispose();

    expect(mock.pool!.destroy).toHaveBeenCalledOnce();

    const nextRelay = fakeRelay();
    mock.pool = {
      ensureRelay: vi.fn().mockResolvedValue(nextRelay),
      publish: vi.fn(async () => []),
      destroy: vi.fn(),
    };
    port.subscribe([RELAY_ONE], [{ kinds: [30078] }], { onEvent: vi.fn() });
    await settle();

    expect(mock.poolConstructor).toHaveBeenCalledTimes(2);
    port.dispose();
  });
});
