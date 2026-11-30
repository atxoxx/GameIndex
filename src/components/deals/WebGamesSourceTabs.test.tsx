import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import WebGamesSourceTabs, { WEBGAMES_GROUP_SOURCES } from "./WebGamesSourceTabs";
import { WEB_GAME_SOURCES } from "../../types/webgames";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));

describe("WebGamesSourceTabs", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("offers Spawn in the source strip", () => {
    render(<WebGamesSourceTabs value="gx" onChange={vi.fn()} />);

    expect(screen.getByRole("tab", { name: "webgames.source.spawn" })).toBeInTheDocument();
    // Every type-level source has a tab, so adding one to WebGameSource without
    // adding it here is caught by this parity check.
    const ids = WEBGAMES_GROUP_SOURCES.map((source) => source.id);
    for (const source of WEB_GAME_SOURCES) expect(ids).toContain(source);
  });

  it("selects Spawn", () => {
    const onChange = vi.fn();
    render(<WebGamesSourceTabs value="gx" onChange={onChange} />);

    fireEvent.click(screen.getByRole("tab", { name: "webgames.source.spawn" }));
    expect(onChange).toHaveBeenCalledWith("spawn");
  });
});
