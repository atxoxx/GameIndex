import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: () => {} }),
}));

vi.mock("../../context/LanguageContext", async () => {
  const { translate } = await import("../../i18n");
  return {
    useLanguage: () => ({
      language: "en",
      setLanguage: async () => {},
      languages: [],
      t: (key: string, vars?: Record<string, unknown>) => translate(key, "en", vars),
    }),
  };
});

import { cleanup, fireEvent, render } from "@testing-library/react";
import StoreGameGrid from "./StoreGameGrid";
import type { StoreGameSummary } from "../../types/game";

vi.mock("../../hooks/useGameCardArt", () => ({
  useGameCardArt: () => ({
    displayUrl: "cover.jpg",
    staticPosterUrl: "cover.jpg",
    animatedPosterUrl: null,
    isIcon: false,
    handleError: () => {},
  }),
}));

vi.mock("../../context/CrackWatchContext", () => ({
  useCrackWatch: () => null,
}));

vi.mock("../../context/PriceContext", () => ({
  usePrice: () => null,
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

class NoopIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", NoopIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const games = [
  { id: 1, slug: "hades", name: "Hades", genres: [], platforms: [] },
  { id: 2, slug: "celeste", name: "Celeste", genres: [], platforms: [] },
] as unknown as StoreGameSummary[];

function renderGrid(compareSlugs = new Set<string>()) {
  const onCompare = vi.fn();
  const { container } = render(
    <StoreGameGrid
      games={games}
      loading={false}
      error={null}
      hasMore={false}
      onLoadMore={() => {}}
      onCardClick={() => {}}
      onCompare={onCompare}
      compareSlugs={compareSlugs}
    />
  );
  return { container, onCompare };
}

describe("StoreGameGrid compare wiring", () => {
  it("marks pinned cards active and forwards compare clicks", () => {
    const { container, onCompare } = renderGrid(new Set(["hades"]));

    const buttons = container.querySelectorAll(".store-card-compare");
    expect(buttons.length).toBe(2);
    expect(buttons[0].classList.contains("active")).toBe(true);
    expect(buttons[1].classList.contains("active")).toBe(false);

    fireEvent.click(buttons[1]);
    expect(onCompare).toHaveBeenCalledWith(games[1], expect.anything());
  });
});

describe("StoreGameGrid windowing", () => {
  it("never mounts a large catalogue in full before the window is measured", () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      id: i + 1,
      slug: `game-${i + 1}`,
      name: `Game ${i + 1}`,
      genres: [],
      platforms: [],
    })) as unknown as StoreGameSummary[];

    const { container } = render(
      <StoreGameGrid
        games={many}
        loading={false}
        error={null}
        hasMore
        onLoadMore={() => {}}
        onCardClick={() => {}}
      />
    );

    const cells = container.querySelectorAll(".store-game-cell");
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.length).toBeLessThan(120);
  });
});
