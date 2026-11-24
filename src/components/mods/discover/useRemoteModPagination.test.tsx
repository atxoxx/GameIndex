import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useGuardedLoadMore } from "./useRemoteModPagination";

describe("useGuardedLoadMore", () => {
  it("coalesces same-frame requests and re-arms after the page settles", () => {
    const onLoadMore = vi.fn();
    const { result, rerender } = renderHook(
      ({ loadingMore }: { loadingMore: boolean }) =>
        useGuardedLoadMore(onLoadMore, {
          enabled: true,
          loading: false,
          loadingMore,
        }),
      { initialProps: { loadingMore: false } },
    );

    act(() => {
      result.current();
      result.current();
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    rerender({ loadingMore: true });
    rerender({ loadingMore: false });

    act(() => result.current());
    expect(onLoadMore).toHaveBeenCalledTimes(2);
  });
});
