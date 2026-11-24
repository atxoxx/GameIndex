import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import BigScreenDeals from "./BigScreenDeals";

const { invokeMock, pending, languageValue } = vi.hoisted(() => {
  const pending = new Map<string, (value: unknown) => void>();
  return {
    pending,
    invokeMock: vi.fn(),
    languageValue: {
      t: (key: string) => key,
      language: "en",
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => languageValue,
}));
vi.mock("../../hooks/useFocusable", () => ({
  useFocusable: () => ({}),
}));
vi.mock("./DiscoverTabs", () => ({ default: () => <div>discover tabs</div> }));
vi.mock("./BigScreenRailSection", () => ({
  default: ({ title, items }: { title: string; items: unknown[] }) => (
    <section data-testid={`rail-${title}`}>
      <h2>{title}</h2>
      <span>{items.length} items</span>
    </section>
  ),
}));
vi.mock("./BigScreenState", () => ({
  BigScreenLoadingState: ({ message }: { message: string }) => (
    <div data-testid="loading">{message}</div>
  ),
  BigScreenErrorState: ({ message }: { message: string }) => (
    <div data-testid="error">{message}</div>
  ),
  BigScreenEmptyState: ({ message }: { message: string }) => (
    <div data-testid="empty">{message}</div>
  ),
}));

afterEach(() => {
  cleanup();
  pending.clear();
  invokeMock.mockReset();
});

describe("BigScreenDeals section states", () => {
  it("reveals each feed as it settles instead of waiting for all three", async () => {
    invokeMock.mockImplementation(
      (command: string) =>
        new Promise((resolve) => {
          pending.set(command, resolve);
        }),
    );

    render(<BigScreenDeals />);

    expect(screen.getAllByTestId("loading")).toHaveLength(3);

    await act(async () => {
      pending.get("fetch_gamepass_catalog")?.([
        { id: "gp-1", title: "Game Pass Pick" },
      ]);
      await Promise.resolve();
    });

    expect(screen.getByText("bigscreen.deals.gamepassTitles")).toBeInTheDocument();
    expect(screen.getByText("1 items")).toBeInTheDocument();
    expect(screen.getAllByTestId("loading")).toHaveLength(2);

    await act(async () => {
      pending.get("fetch_isthereanydeal_deals")?.([]);
      await Promise.resolve();
    });

    expect(screen.getAllByTestId("loading")).toHaveLength(1);
    expect(screen.getByText("bigscreen.deals.noDeals")).toBeInTheDocument();

    await act(async () => {
      pending.get("fetch_giveaways")?.([{ id: "give-1", title: "Freebie" }]);
      await Promise.resolve();
    });

    expect(screen.queryAllByTestId("loading")).toHaveLength(0);
    expect(screen.getByText("bigscreen.deals.freeGamesTitle")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("rail-bigscreen.deals.freeGamesTitle")).getByText(
        "1 items",
      ),
    ).toBeInTheDocument();
  });

  it("keeps one failed section local to its rail", async () => {
    invokeMock.mockImplementation(
      (command: string) =>
        new Promise((resolve, reject) => {
          if (command === "fetch_gamepass_catalog") {
            pending.set(command, reject);
            return;
          }
          pending.set(command, resolve);
        }),
    );

    render(<BigScreenDeals />);

    await act(async () => {
      pending.get("fetch_gamepass_catalog")?.(new Error("offline"));
      await Promise.resolve();
    });

    expect(screen.getByTestId("error")).toHaveTextContent(
      "bigscreen.deals.loadGamepassError",
    );
    expect(screen.getAllByTestId("loading")).toHaveLength(2);
  });
});
