import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import SettingsSidebar from "./SettingsSidebar";

vi.mock("../../context/UpdateContext", () => ({
  useUpdate: () => ({ status: "idle" }),
}));
vi.mock("../../utils/preloads", () => ({ preloadSettingsTab: vi.fn() }));

function renderSidebar() {
  return render(
    <MemoryRouter>
      <SettingsSidebar
        groups={[]}
        activeTab="general"
        searchIndex={[]}
        connectedIntegrations={0}
        version="test"
        t={(key) => key}
      />
    </MemoryRouter>,
  );
}

describe("SettingsSidebar shortcuts", () => {
  afterEach(() => {
    cleanup();
    document.querySelectorAll("[data-test-palette]").forEach((node) => node.remove());
  });

  it("focuses Settings search for Ctrl+K and Cmd+K when unhandled", () => {
    renderSidebar();
    const search = screen.getByRole("combobox");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(search).toHaveFocus();

    search.blur();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(search).toHaveFocus();
  });

  it("ignores Ctrl/Cmd+K already defaultPrevented by the global owner", () => {
    renderSidebar();
    const search = screen.getByRole("combobox");

    const event = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    event.preventDefault();
    window.dispatchEvent(event);

    expect(search).not.toHaveFocus();
  });

  it("does not open Settings search while a command palette is active", () => {
    renderSidebar();
    const search = screen.getByRole("combobox");
    const palette = document.createElement("div");
    palette.dataset.testPalette = "";
    palette.setAttribute("role", "dialog");
    document.body.append(palette);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(search).not.toHaveFocus();

    // The existing dialog guard also keeps `/` from escaping the palette.
    fireEvent.keyDown(window, { key: "/" });
    expect(search).not.toHaveFocus();
  });

  it("keeps the slash shortcut unchanged when no palette is active", () => {
    renderSidebar();
    const search = screen.getByRole("combobox");

    fireEvent.keyDown(window, { key: "/" });
    expect(search).toHaveFocus();
  });
});
