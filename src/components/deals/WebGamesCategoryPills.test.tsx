import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import WebGamesCategoryPills from "./WebGamesCategoryPills";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

describe("WebGamesCategoryPills", () => {
  it("renders All plus every Spawn genre and marks the current one", () => {
    render(<WebGamesCategoryPills value="all" onChange={vi.fn()} />);

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(36);
    expect(screen.getByRole("button", { name: "webgames.categoryAll" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Shared genre keys are used where a Spawn slug matches.
    expect(screen.getByRole("button", { name: "webgames.genre.action" })).toBeInTheDocument();
    // Everything else falls back to a title-cased slug.
    expect(screen.getByRole("button", { name: "Arena Brawler" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "City Builder" })).toBeInTheDocument();
  });

  it("reports the selected genre slug", () => {
    const onChange = vi.fn();
    render(<WebGamesCategoryPills value="action" onChange={onChange} />);

    const action = screen.getByRole("button", { name: "webgames.genre.action" });
    expect(action).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "Tower Defense" }));
    expect(onChange).toHaveBeenCalledWith("tower-defense");

    fireEvent.click(screen.getByRole("button", { name: "webgames.categoryAll" }));
    expect(onChange).toHaveBeenLastCalledWith("all");
  });
});
