import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import DealsResults from "./DealsResults";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

vi.mock("./DealsSkeletonGrid", () => ({
  default: () => <div data-testid="deals-skeleton" />,
}));

const items = Array.from({ length: 80 }, (_, index) => ({ id: `deal-${index}` }));
const getItemKey = (item: { id: string }) => item.id;
const renderItem = (item: { id: string }) => (
  <div key={item.id} data-testid="deal-card">
    {item.id}
  </div>
);

function view(overrides: Partial<React.ComponentProps<typeof DealsResults<{ id: string }>>> = {}) {
  return render(
    <DealsResults
      loading={false}
      error={null}
      empty={false}
      shown={items.length}
      total={items.length}
      density="cozy"
      items={items}
      getItemKey={getItemKey}
      renderItem={renderItem}
      emptyIcon={null}
      emptyMessage="empty"
      onRetry={vi.fn()}
      onReset={vi.fn()}
      {...overrides}
    />,
  );
}

describe("DealsResults", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps a paged grid mounted across countdown-like array refreshes", () => {
    const { rerender } = view();
    expect(screen.getAllByTestId("deal-card")).toHaveLength(36);

    fireEvent.click(screen.getByText("deals.loadMore"));
    expect(screen.getAllByTestId("deal-card")).toHaveLength(72);

    rerender(
      <DealsResults
        loading
        error={null}
        empty={false}
        shown={items.length}
        total={items.length}
        density="cozy"
        items={items.map((item) => ({ ...item }))}
        getItemKey={getItemKey}
        renderItem={renderItem}
        emptyIcon={null}
        emptyMessage="empty"
        onRetry={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    expect(screen.getAllByTestId("deal-card")).toHaveLength(72);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByTestId("deals-skeleton")).not.toBeInTheDocument();
  });

  it("keeps settled rows visible when a refresh fails", () => {
    const { rerender } = view({ items: items.slice(0, 4), shown: 4, total: 4 });

    rerender(
      <DealsResults
        loading={false}
        error="network down"
        empty={false}
        shown={4}
        total={4}
        density="cozy"
        items={items.slice(0, 4).map((item) => ({ ...item }))}
        getItemKey={getItemKey}
        renderItem={renderItem}
        emptyIcon={null}
        emptyMessage="empty"
        onRetry={vi.fn()}
        onReset={vi.fn()}
      />,
    );

    expect(screen.getAllByTestId("deal-card")).toHaveLength(4);
    expect(screen.getByRole("alert")).toHaveAttribute("title", "network down");
  });
});
