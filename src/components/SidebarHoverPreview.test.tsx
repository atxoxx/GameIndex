import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { Game } from "../types/game";
import {
  SidebarHoverPreview,
  buildSidebarAnchorSelector,
} from "./SidebarHoverPreview";

vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../context/LanguageContext", () => ({
  useLanguage: () => ({ language: "en", t: (key: string) => key }),
}));
vi.mock("../hooks/useGameCardArt", () => ({
  useGameCardArt: () => ({ displayUrl: null, handleError: vi.fn() }),
}));

const game: Game = {
  id: "g1",
  name: "Windowed Game",
  path: "C:/Games/g1.exe",
  platform: "PC",
  addedAt: 1,
} as Game;

function anchorRect(): DOMRect {
  return {
    x: 0,
    y: 100,
    top: 100,
    right: 300,
    bottom: 140,
    left: 0,
    width: 300,
    height: 40,
    toJSON: () => ({}),
  };
}

let sidebar: HTMLDivElement;

beforeEach(() => {
  sidebar = document.createElement("div");
  sidebar.className = "app-sidebar";
  document.body.appendChild(sidebar);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(0), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
});

afterEach(() => {
  cleanup();
  sidebar.remove();
  document.querySelectorAll("[data-sidebar-row-key]").forEach((element) => element.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SidebarHoverPreview", () => {
  it("waits for an initially unmounted windowed row and repositions when it mounts", async () => {
    const rowKey = "group:Action:g1";
    const selector = buildSidebarAnchorSelector(rowKey);
    expect(selector).toBe('[data-sidebar-row-key="group\\:Action\\:g1"]');
    render(
      <SidebarHoverPreview
        game={game}
        anchorSelector={selector}
        active
        delay={0}
      />,
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();

    const anchor = document.createElement("div");
    anchor.dataset.sidebarRowKey = rowKey;
    anchor.getBoundingClientRect = () => anchorRect();
    await act(async () => {
      sidebar.append(anchor);
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector(selector!)).toBe(anchor);
    await waitFor(() => {
      expect(document.querySelector(".sidebar-hover-preview")).toBeInTheDocument();
    });
    expect(screen.getByRole("tooltip", { hidden: true })).toHaveAttribute(
      "data-preview-anchor-id",
      "g1",
    );

    anchor.remove();
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByRole("tooltip", { hidden: true })).toBeNull();
    });

    const remounted = document.createElement("div");
    remounted.dataset.sidebarRowKey = rowKey;
    remounted.getBoundingClientRect = () => anchorRect();
    await act(async () => {
      sidebar.append(remounted);
      window.dispatchEvent(new Event("resize"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole("tooltip", { hidden: true })).toBeInTheDocument();
  });

  it("scopes DOM observation to the sidebar region", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    const rowKey = "group:Action:g1";
    const anchor = document.createElement("div");
    anchor.dataset.sidebarRowKey = rowKey;
    anchor.getBoundingClientRect = () => anchorRect();
    sidebar.append(anchor);

    render(
      <SidebarHoverPreview
        game={game}
        anchorSelector={buildSidebarAnchorSelector(rowKey)}
        active
        delay={0}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector(".sidebar-hover-preview")).toBeInTheDocument();
    });
    expect(observe).toHaveBeenCalledWith(sidebar, { childList: true, subtree: true });
    expect(observe).not.toHaveBeenCalledWith(document.body, expect.anything());
  });

  it("clears pending show and hide callbacks on replacement and unmount", () => {
    vi.useFakeTimers();
    const schedule = vi.spyOn(globalThis, "setTimeout");
    const clear = vi.spyOn(globalThis, "clearTimeout");
    const props = {
      game,
      anchorSelector: buildSidebarAnchorSelector("group:Action:g1"),
      delay: 1_000,
    };
    const view = render(<SidebarHoverPreview {...props} active />);
    const showTimer = schedule.mock.results[schedule.mock.results.length - 1]?.value;

    view.rerender(<SidebarHoverPreview {...props} active={false} />);
    const hideTimer = schedule.mock.results[schedule.mock.results.length - 1]?.value;
    expect(clear).toHaveBeenCalledWith(showTimer);

    view.rerender(<SidebarHoverPreview {...props} active />);
    const replacementShowTimer = schedule.mock.results[schedule.mock.results.length - 1]?.value;
    expect(clear).toHaveBeenCalledWith(hideTimer);

    view.unmount();
    expect(clear).toHaveBeenCalledWith(replacementShowTimer);
  });
});
