import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { GameMod } from "../../types/mods";
import ModRow from "./ModRow";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

function makeMod(overrides: Partial<GameMod> = {}): GameMod {
  return {
    id: "mod-1",
    gameId: "game",
    name: "Workshop #123",
    engine: "workshop",
    kind: "folder",
    path: "C:/workshop/content/123",
    notes: "workshop:123",
    enabled: true,
    loadOrder: 0,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function renderRow(mod: GameMod, titles: Record<string, string>) {
  render(
    <ModRow
      mod={mod}
      workshopTitles={titles}
      orderIndex={0}
      isSelected={false}
      isMultiSelected={false}
      hasConflict={false}
      showEngine
      dragEnabled={false}
      dragOver={false}
      onSelect={vi.fn()}
      onToggleSelect={vi.fn()}
      onToggleEnabled={vi.fn()}
      onDragStart={vi.fn()}
      onDragOver={vi.fn()}
      onDragLeave={vi.fn()}
      onDrop={vi.fn()}
    />,
  );
}

describe("ModRow workshop names", () => {
  afterEach(cleanup);

  it("shows the resolved Steam title and keeps the id in the tooltip", () => {
    renderRow(makeMod(), { "123": "Better UI" });

    const name = screen.getByText("Better UI");
    expect(name).toHaveAttribute("title", "Better UI (Workshop #123)");
  });

  it("falls back to the placeholder id while the lookup is pending", () => {
    renderRow(makeMod(), {});

    expect(screen.getByText("Workshop #123")).toHaveAttribute("title", "Workshop #123");
  });

  it("leaves names resolved from a local manifest alone", () => {
    renderRow(makeMod({ name: "Local Manifest Name" }), { "123": "Steam Title" });

    expect(screen.getByText("Local Manifest Name")).toHaveAttribute("title", "Local Manifest Name");
  });
});
