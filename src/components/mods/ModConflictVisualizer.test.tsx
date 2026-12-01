import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { GameMod, ModConflict } from "../../types/mods";
import ModConflictVisualizer from "./ModConflictVisualizer";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars ? `${key}(${Object.values(vars).join(",")})` : key,
  }),
}));

function makeMod(id: string, overrides: Partial<GameMod> = {}): GameMod {
  return {
    id,
    gameId: "game",
    name: `Mod ${id}`,
    engine: "generic",
    kind: "folder",
    path: `C:/mods/${id}`,
    enabled: true,
    loadOrder: 0,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("ModConflictVisualizer", () => {
  afterEach(cleanup);

  it("celebrates the selected mod only when it is the reported winner", () => {
    const selected = makeMod("a", { loadOrder: 1 });
    const other = makeMod("b", { loadOrder: 0 });
    const conflicts: ModConflict[] = [
      {
        relativePath: "textures/x.dds",
        modIds: ["b", "a"],
        winnerModId: "a",
        disabledModIds: [],
      },
    ];

    render(
      <ModConflictVisualizer
        selectedMod={selected}
        conflicts={conflicts}
        mods={[other, selected]}
      />,
    );

    expect(screen.getByText("mods.precedenceWinner(2)")).toBeInTheDocument();
    expect(screen.queryByText("mods.conflictNoWinner")).toBeNull();
  });

  it("never marks a disabled provider as the winner", () => {
    const selected = makeMod("a", { enabled: false });
    const other = makeMod("b", { enabled: false, loadOrder: 1 });
    const conflicts: ModConflict[] = [
      {
        relativePath: "textures/x.dds",
        modIds: ["a", "b"],
        disabledModIds: ["a", "b"],
      },
    ];

    render(
      <ModConflictVisualizer
        selectedMod={selected}
        conflicts={conflicts}
        mods={[selected, other]}
      />,
    );

    expect(screen.getByText("mods.conflictNoWinner")).toBeInTheDocument();
    expect(screen.queryByText("mods.precedenceWinner")).toBeNull();
    expect(screen.getByText(/mods\.conflictDisabled/)).toBeInTheDocument();  });

  it("labels the loser with the actual winner's order", () => {
    const selected = makeMod("a", { loadOrder: 0 });
    const lowWinner = makeMod("c", { loadOrder: 1 });
    const highDisabled = makeMod("b", { enabled: false, loadOrder: 5 });
    const conflicts: ModConflict[] = [
      {
        relativePath: "textures/x.dds",
        modIds: ["a", "b", "c"],
        winnerModId: "c",
        disabledModIds: ["b"],
      },
    ];

    render(
      <ModConflictVisualizer
        selectedMod={selected}
        conflicts={conflicts}
        mods={[selected, lowWinner, highDisabled]}
      />,
    );

    // The loser pill reads the winner's #2, not the disabled provider's #6.
    expect(screen.getByText("mods.precedenceLoser(2)")).toBeInTheDocument();
  });
});
