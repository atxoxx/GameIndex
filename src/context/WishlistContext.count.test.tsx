import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { WishlistProvider, useWishlistCount } from "./WishlistContext";

vi.mock("../hooks/useWishlist", () => ({
  useWishlistState: () => ({
    wishlist: [],
    hydrated: true,
    isWishlisted: () => false,
    toggle: () => {},
    remove: () => {},
    setNote: () => {},
    clear: () => {},
    count: 0,
  }),
}));

function CountProbe() {
  const count = useWishlistCount();
  return <span data-testid="count">{count}</span>;
}

const baseValue = {
  wishlist: [],
  hydrated: true,
  isWishlisted: () => false,
  toggle: () => {},
  remove: () => {},
  setNote: () => {},
  clear: () => {},
};

function Harness({ count }: { count: number }) {
  return (
    <WishlistProvider value={{ ...baseValue, count }}>
      <CountProbe />
    </WishlistProvider>
  );
}

describe("useWishlistCount", () => {
  it("subscribes to the count-only surface", () => {
    const view = render(<Harness count={2} />);
    expect(screen.getByTestId("count")).toHaveTextContent("2");

    view.rerender(<Harness count={5} />);
    expect(screen.getByTestId("count")).toHaveTextContent("5");
  });
});
