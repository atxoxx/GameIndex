import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { GameMod } from "../../types/mods";
import ModList from "./ModList";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

function makeMod(index: number): GameMod {
  return {
    id: `mod-${index}`,
    gameId: "game",
    name: `Mod ${index}`,
    engine: "generic",
    kind: "folder",
    path: `C:/mods/${index}`,
    enabled: true,
    loadOrder: index,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
  };
}

const mods = Array.from({ length: 300 }, (_, index) => makeMod(index));

describe("ModList", () => {
  afterEach(cleanup);

  it("windows a large load order while keeping the listbox interactive", () => {
    render(
      <ModList
        mods={mods}
        sortedMods={mods}
        workshopTitles={{}}
        selectedId={null}
        onSelectMod={vi.fn()}
        selectedIds={new Set()}
        onToggleSelectMod={vi.fn()}
        onToggleSelectAll={vi.fn()}
        allSelected={false}
        onToggleEnabled={vi.fn()}
        onReorder={vi.fn()}
        conflictsByMod={new Map()}
        engines={[]}
        supportsReorder={false}
        dragEnabled={false}
        bulkProcessing={false}
        onBulkEnable={vi.fn()}
        onBulkDisable={vi.fn()}
        onBulkDelete={vi.fn()}
        onClearSelection={vi.fn()}
        onClearFilters={vi.fn()}
      />,
    );

    const mounted = screen.getAllByRole("option");
    expect(mounted.length).toBeGreaterThan(0);
    expect(mounted.length).toBeLessThan(mods.length);
    // The spacers stand in for the off-window rows; if they were missing (or
    // compressible) the list would lose its scroll range.
    expect(document.querySelector(".mods-virtual-spacer")).not.toBeNull();
  });
});
