import { beforeEach, describe, expect, it } from "vitest";
import {
  clearStoreSyncStatus,
  loadStoreSyncStatus,
  loadStoreSyncStatuses,
  saveStoreSyncStatus,
} from "./syncStatus";

const KEY = "gamelib-store-sync-status";

describe("store sync status", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("saves and loads a compact status", () => {
    saveStoreSyncStatus("steam", {
      lastSync: 100,
      success: true,
      games: 40,
      newGames: 3,
      warnings: ["one warning"],
    });

    expect(loadStoreSyncStatus("steam")).toEqual({
      lastSync: 100,
      success: true,
      cancelled: undefined,
      games: 40,
      newGames: 3,
      playtime: undefined,
      achievements: undefined,
      skipped: undefined,
      warnings: ["one warning"],
      error: undefined,
    });
  });

  it("keeps stores independent and clears one at a time", () => {
    saveStoreSyncStatus("steam", { lastSync: 1, success: true, warnings: [] });
    saveStoreSyncStatus("gog", { lastSync: 2, success: false, warnings: [] });

    clearStoreSyncStatus("steam");

    expect(loadStoreSyncStatus("steam")).toBeNull();
    expect(loadStoreSyncStatus("gog")?.lastSync).toBe(2);
    expect(Object.keys(loadStoreSyncStatuses())).toEqual(["gog"]);
  });

  it("ignores malformed records instead of throwing", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        steam: { lastSync: "yesterday", success: true },
        epic: { lastSync: 4, success: true, warnings: ["ok", 7] },
        gog: null,
        other: { lastSync: 1 },
      }),
    );

    expect(loadStoreSyncStatus("steam")).toBeNull();
    expect(loadStoreSyncStatus("epic")?.warnings).toEqual(["ok"]);
    expect(loadStoreSyncStatus("gog")).toBeNull();
    expect((loadStoreSyncStatuses() as Record<string, unknown>).other).toBeUndefined();
  });

  it("survives unavailable storage", () => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error("blocked");
    };
    try {
      expect(loadStoreSyncStatuses()).toEqual({});
    } finally {
      Storage.prototype.getItem = original;
    }
  });
});
