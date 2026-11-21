import { describe, expect, it } from "vitest";

import type { EpicSyncResult } from "../../types/epic";
import type { GogSyncResult } from "../../types/gog";
import type { SteamSyncResult } from "../../types/steam";
import {
  shouldReconcileEpicRemovals,
  summarizeEpicSyncResult,
} from "./useEpicIntegration";
import {
  shouldReconcileGogRemovals,
  summarizeGogSyncResult,
} from "./useGogIntegration";
import { summarizeSteamSyncResult } from "./useSteamIntegration";

const steamResult: SteamSyncResult = {
  success: true,
  gamesSynced: 5,
  playtimeUpdated: 2,
  achievementsSynced: 1,
  syncedGames: [],
  installedAppids: [],
};

const epicResult: EpicSyncResult = {
  success: true,
  gamesImported: 12,
  gamesSkipped: 2,
  errors: [],
  lastSync: 1_700_000_000,
  syncedGames: [],
  libraryComplete: true,
};

const gogResult: GogSyncResult = {
  success: true,
  gamesImported: 30,
  gamesSkipped: 1,
  errors: [],
  lastSync: 1_700_000_100,
  syncedGames: [],
  libraryComplete: true,
};

describe("summarizeSteamSyncResult", () => {
  it("converts a successful result into the persisted shape", () => {
    const status = summarizeSteamSyncResult(steamResult, {
      warnings: ["one warning"],
      newGames: 3,
      now: 42,
    });

    expect(status).toMatchObject({
      lastSync: 42,
      success: true,
      games: 5,
      playtime: 2,
      achievements: 1,
      newGames: 3,
      warnings: ["one warning"],
      cancelled: undefined,
      error: undefined,
    });
  });

  it("marks a cancelled run without an error", () => {
    const status = summarizeSteamSyncResult(
      {
        ...steamResult,
        success: false,
        cancelled: true,
        error: "interrupted",
      },
      { warnings: [], newGames: 0, now: 43 },
    );

    expect(status.success).toBe(false);
    expect(status.cancelled).toBe(true);
    expect(status.error).toBeUndefined();
  });

  it("keeps the backend error for a hard failure", () => {
    const status = summarizeSteamSyncResult(
      { ...steamResult, success: false, error: "rate limited" },
      { warnings: [], newGames: 0, now: 44 },
    );

    expect(status.success).toBe(false);
    expect(status.error).toBe("rate limited");
  });
});

describe("summarizeEpicSyncResult / summarizeGogSyncResult", () => {
  it("uses the backend timestamp and counts", () => {
    expect(
      summarizeEpicSyncResult(epicResult, {
        warnings: ["page failed"],
        newGames: 4,
        now: 1,
      }),
    ).toMatchObject({
      lastSync: 1_700_000_000,
      success: true,
      games: 12,
      skipped: 2,
      newGames: 4,
      warnings: ["page failed"],
    });

    expect(
      summarizeGogSyncResult(gogResult, { warnings: [], newGames: 0, now: 1 }),
    ).toMatchObject({
      lastSync: 1_700_000_100,
      success: true,
      games: 30,
      skipped: 1,
    });
  });

  it("falls back to the current time when the backend sends no timestamp", () => {
    const status = summarizeEpicSyncResult(
      { ...epicResult, success: false, errors: ["boom"], lastSync: 0 },
      { warnings: [], newGames: 0, now: 555 },
    );

    expect(status.lastSync).toBe(555);
    expect(status.error).toBe("boom");
  });

  it("does not report an error for a cancellation", () => {
    const status = summarizeGogSyncResult(
      { ...gogResult, success: false, cancelled: true, errors: ["cancelled"] },
      { warnings: [], newGames: 0, now: 1 },
    );

    expect(status.cancelled).toBe(true);
    expect(status.success).toBe(false);
    expect(status.error).toBeUndefined();
  });
});

describe("removal reconciliation guards", () => {
  const healthy = {
    libraryComplete: true,
    cancelled: false,
    syncedCount: 10,
    previousStoreGames: 12,
    missingCount: 2,
  };

  it("allows a complete, non-cancelled sync with plausible removals", () => {
    expect(shouldReconcileEpicRemovals(healthy)).toBe(true);
    expect(shouldReconcileGogRemovals(healthy)).toBe(true);
  });

  it("refuses when the library response was incomplete", () => {
    expect(
      shouldReconcileEpicRemovals({ ...healthy, libraryComplete: undefined }),
    ).toBe(false);
    expect(
      shouldReconcileGogRemovals({ ...healthy, libraryComplete: false }),
    ).toBe(false);
  });

  it("refuses after a cancellation", () => {
    expect(
      shouldReconcileEpicRemovals({ ...healthy, cancelled: true }),
    ).toBe(false);
    expect(shouldReconcileGogRemovals({ ...healthy, cancelled: true })).toBe(
      false,
    );
  });

  it("refuses an empty sync result", () => {
    expect(shouldReconcileEpicRemovals({ ...healthy, syncedCount: 0 })).toBe(
      false,
    );
    expect(shouldReconcileGogRemovals({ ...healthy, syncedCount: 0 })).toBe(
      false,
    );
  });

  it("refuses when more rows would be removed than the store ever had", () => {
    expect(
      shouldReconcileEpicRemovals({
        ...healthy,
        missingCount: 13,
        previousStoreGames: 12,
      }),
    ).toBe(false);
    expect(
      shouldReconcileGogRemovals({
        ...healthy,
        missingCount: 13,
        previousStoreGames: 12,
      }),
    ).toBe(false);
  });

  it("does nothing when no rows are missing", () => {
    expect(shouldReconcileEpicRemovals({ ...healthy, missingCount: 0 })).toBe(
      false,
    );
    expect(shouldReconcileGogRemovals({ ...healthy, missingCount: 0 })).toBe(
      false,
    );
  });
});
