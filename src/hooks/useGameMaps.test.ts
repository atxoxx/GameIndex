import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useGameMaps } from "./useGameMaps";
import type { MapSourceResult } from "../types/game";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const sources: MapSourceResult[] = [
  {
    id: "mapgenie",
    label: "MapGenie",
    title: "Elden Ring",
    url: "https://mapgenie.io/elden-ring/maps/the-lands-between",
    maps: [
      {
        title: "The Lands Between",
        url: "https://mapgenie.io/elden-ring/maps/the-lands-between",
      },
    ],
  },
  {
    id: "wand",
    label: "Wand",
    title: "Elden Ring",
    url: "https://wand.com/maps/elden-ring",
    maps: [{ title: "Elden Ring", url: "https://wand.com/maps/elden-ring" }],
  },
];

describe("useGameMaps", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("returns every resolved provider", async () => {
    invokeMock.mockResolvedValue(sources);

    const { result } = renderHook(() => useGameMaps("Elden Ring"));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.sources).toHaveLength(2);
    expect(invokeMock).toHaveBeenCalledWith("fetch_game_maps", {
      gameName: "Elden Ring",
    });
  });

  it("reports an empty ready result when no provider matches", async () => {
    invokeMock.mockResolvedValue([]);

    const { result } = renderHook(() => useGameMaps("Some Obscure Game"));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.sources).toEqual([]);
  });

  it("treats a failed lookup as empty instead of throwing", async () => {
    invokeMock.mockRejectedValue(new Error("offline"));

    const { result } = renderHook(() => useGameMaps("Elden Ring"));

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.sources).toEqual([]);
  });

  it("never queries the backend for a blank name", () => {
    const { result } = renderHook(() => useGameMaps("   "));

    expect(result.current.status).toBe("ready");
    expect(result.current.sources).toEqual([]);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("stays unresolved until the consumer enables the lookup", async () => {
    invokeMock.mockResolvedValue(sources);

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useGameMaps("Elden Ring", { enabled }),
      { initialProps: { enabled: false } },
    );

    expect(result.current.status).toBe("loading");
    expect(invokeMock).not.toHaveBeenCalled();

    rerender({ enabled: true });

    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(result.current.sources).toHaveLength(2);
  });

  it("keeps a completed lookup when disabled and does not refetch on revisit", async () => {
    invokeMock.mockResolvedValue(sources);

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useGameMaps("Elden Ring", { enabled }),
      { initialProps: { enabled: true } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    rerender({ enabled: false });
    expect(result.current.status).toBe("ready");
    expect(result.current.sources).toHaveLength(2);

    rerender({ enabled: true });
    expect(result.current.status).toBe("ready");
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("does not expose a previous game's completed lookup while disabled", async () => {
    invokeMock.mockResolvedValue(sources);

    const { result, rerender } = renderHook(
      ({ name, enabled }: { name: string; enabled: boolean }) =>
        useGameMaps(name, { enabled }),
      { initialProps: { name: "Elden Ring", enabled: true } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    rerender({ name: "Another Game", enabled: false });
    expect(result.current.status).toBe("loading");
    expect(result.current.sources).toEqual([]);
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("restores the completed result when a name changes A → B → A mid-request", async () => {
    let resolveSecond!: (value: MapSourceResult[]) => void;
    invokeMock
      .mockResolvedValueOnce(sources)
      .mockImplementationOnce(
        () => new Promise<MapSourceResult[]>((resolve) => (resolveSecond = resolve)),
      );

    const { result, rerender } = renderHook(
      ({ name }: { name: string }) => useGameMaps(name),
      { initialProps: { name: "Elden Ring" } },
    );
    await waitFor(() => expect(result.current.status).toBe("ready"));

    rerender({ name: "Another Game" });
    expect(result.current.status).toBe("loading");

    rerender({ name: "Elden Ring" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.sources).toEqual(sources);
    expect(invokeMock).toHaveBeenCalledTimes(2);

    // The cancelled B response must not overwrite A.
    resolveSecond([{ ...sources[0], id: "wrong", label: "Wrong" }]);
  });
});
