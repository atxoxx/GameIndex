import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import {
  __prefetchStateForTests,
  __resetPrefetchForTests,
  usePrefetchImage,
} from "./SteamGridDbContext";

beforeEach(() => {
  __resetPrefetchForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetPrefetchForTests();
});

describe("usePrefetchImage", () => {
  it("drops a queued URL when the consumer switches to another slide", () => {
    const { rerender } = renderHook(
      ({ url }: { url: string | null }) => usePrefetchImage(url),
      { initialProps: { url: "https://cdn.example/a.webp" } },
    );

    expect(__prefetchStateForTests().queue).toEqual(["https://cdn.example/a.webp"]);

    rerender({ url: "https://cdn.example/b.webp" });

    const state = __prefetchStateForTests();
    expect(state.queue).not.toContain("https://cdn.example/a.webp");
    expect(state.queue).toEqual(["https://cdn.example/b.webp"]);
    expect(state.wanted).toEqual(["https://cdn.example/b.webp"]);
  });

  it("cancels queued work when the hero unmounts or motion gating clears the URL", () => {
    const { rerender, unmount } = renderHook(
      ({ url }: { url: string | null }) => usePrefetchImage(url),
      { initialProps: { url: "https://cdn.example/hero.webp" as string | null } },
    );
    expect(__prefetchStateForTests().queue).toContain("https://cdn.example/hero.webp");

    rerender({ url: null });
    expect(__prefetchStateForTests().queue).toEqual([]);

    rerender({ url: "https://cdn.example/hero.webp" });
    expect(__prefetchStateForTests().queue).toContain("https://cdn.example/hero.webp");

    unmount();
    expect(__prefetchStateForTests().queue).toEqual([]);
    expect(__prefetchStateForTests().wanted).toEqual([]);
  });

  it("keeps a URL queued while another surface still wants it", () => {
    const first = renderHook(() => usePrefetchImage("https://cdn.example/shared.webp"));
    const second = renderHook(() => usePrefetchImage("https://cdn.example/shared.webp"));

    first.unmount();
    expect(__prefetchStateForTests().queue).toContain("https://cdn.example/shared.webp");

    second.unmount();
    expect(__prefetchStateForTests().queue).toEqual([]);
  });
});
