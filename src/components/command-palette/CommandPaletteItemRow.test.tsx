import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Dices } from "lucide-react";
import CommandPaletteItemRow from "./CommandPaletteItemRow";
import type { PaletteItem } from "./commandPaletteTypes";

function item(overrides: Partial<PaletteItem> = {}): PaletteItem {
  return {
    id: "item-1",
    category: "games",
    title: "Elden Ring",
    subtitle: "PC · 96h",
    onSelect: vi.fn(),
    ...overrides,
  } as PaletteItem;
}

function renderRow(overrides: Partial<React.ComponentProps<typeof CommandPaletteItemRow>> = {}) {
  return render(
    <CommandPaletteItemRow
      item={item()}
      index={0}
      isSelected={false}
      cleanQuery=""
      optionId="opt-1"
      onActivate={() => {}}
      onHover={() => {}}
      {...overrides}
    />,
  );
}

describe("CommandPaletteItemRow", () => {
  it("renders the title, badge and subtitle on one line", () => {
    const { container } = renderRow({
      item: item({ badge: "Running", badgeType: "success" }),
    });

    expect(container.querySelector(".cp-row-title")?.textContent).toBe("Elden Ring");
    expect(container.querySelector(".cp-row-sub")?.textContent).toBe("PC · 96h");
    expect(container.querySelector(".cp-badge")?.textContent).toContain("Running");
    expect(container.querySelector(".cp-row-text")).toBeInTheDocument();
  });

  it("marks the selected row and exposes its action hint", () => {
    const { container } = renderRow({
      isSelected: true,
      item: item({ actionText: "Launch", shortcut: "↵" }),
    });

    const row = container.querySelector(".cp-row");
    expect(row?.className).toContain("is-selected");
    expect(row?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Launch")).toBeInTheDocument();
    expect(screen.getByText("↵")).toBeInTheDocument();
  });

  it("only renders quick actions for the selected row", () => {
    const onClick = vi.fn();
    const quickActions = [
      { id: "roll", icon: <Dices size={12} />, title: "Roll", onClick },
    ];

    const { container, rerender } = renderRow({ item: item({ quickActions }) });
    expect(container.querySelectorAll(".cp-row-action")).toHaveLength(0);

    rerender(
      <CommandPaletteItemRow
        item={item({ quickActions })}
        index={0}
        isSelected
        cleanQuery=""
        optionId="opt-1"
        onActivate={() => {}}
        onHover={() => {}}
      />,
    );

    const action = container.querySelector<HTMLButtonElement>(".cp-row-action");
    expect(action).not.toBeNull();
    action?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("uses the bounded thumbnail variant for command-row artwork", () => {
    const { container } = renderRow({
      item: item({ thumb: "asset://localhost/artwork/game-1/cover.png" }),
    });

    expect(container.querySelector(".cp-row-thumb")).toHaveAttribute(
      "src",
      "giasset://local/artwork/game-1/cover_thumb.png"
    );
  });

  it("falls back to the original artwork when the derivative is missing", () => {
    const { container } = renderRow({
      item: item({ thumb: "asset://localhost/artwork/game-1/cover.png" }),
    });
    const image = container.querySelector<HTMLImageElement>(".cp-row-thumb")!;

    fireEvent.error(image);

    expect(image).toHaveAttribute(
      "src",
      "asset://localhost/artwork/game-1/cover.png",
    );
    expect(image.dataset.thumbFallback).toBe("1");
  });

  it("highlights the matched query", () => {
    const { container } = renderRow({ cleanQuery: "elden" });
    expect(container.querySelector("mark.cp-match")?.textContent).toBe("Elden");
  });
});
