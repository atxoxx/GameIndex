import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { GameMod } from "../types/mods";
import { useWorkshopTitles } from "./useWorkshopTitles";

const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

function workshopMod(id: string, name = `Workshop #${id}`): GameMod {
  return {
    id: `mod-${id}`,
    gameId: "game",
    name,
    engine: "workshop",
    kind: "folder",
    path: `C:/workshop/content/${id}`,
    notes: `workshop:${id}`,
    enabled: true,
    loadOrder: 0,
    updateAvailable: false,
    detectedAt: 0,
    updatedAt: 0,
  };
}

describe("useWorkshopTitles", () => {
  beforeEach(() => {
    invoke.mockReset();
    localStorage.clear();
    cleanup();
  });

  it("resolves placeholder names in one batched call", async () => {
    invoke.mockResolvedValue({ "123": "Better UI" });
    const { result } = renderHook(() => useWorkshopTitles([workshopMod("123")]));

    await act(async () => {});

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("mods_workshop_titles", { ids: ["123"] });
    expect(result.current.titles["123"]).toBe("Better UI");
    expect(result.current.resolving).toBe(false);
  });

  it("uses the stored title on the first paint, before Steam answers", () => {
    localStorage.setItem("gamelib.workshop_titles_v1", JSON.stringify({ "123": "Cached UI" }));
    invoke.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useWorkshopTitles([workshopMod("123")]));

    expect(result.current.titles["123"]).toBe("Cached UI");
    expect(result.current.resolving).toBe(false);
  });

  it("skips rows the scanner already named with a manifest title", async () => {
    invoke.mockResolvedValue({});

    renderHook(() => useWorkshopTitles([workshopMod("123", "Real Local Name")]));

    await act(async () => {});
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the placeholders when the lookup fails", async () => {
    invoke.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() => useWorkshopTitles([workshopMod("123")]));

    await act(async () => {});

    expect(result.current.titles).toEqual({});
    expect(result.current.resolving).toBe(false);
  });
});
