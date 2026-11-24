import { describe, expect, it } from "vitest";
import type { Giveaway } from "../../types/deals";
import type { DealGroup } from "./dealsConstants";
import {
  buildGiveawayRails,
  buildStaticDealRails,
  giveawayFilterClock,
} from "./dealsRails";

const deal = (id: string, discount: number): DealGroup =>
  ({
    id,
    slug: id,
    title: id,
    offers: [],
    best: {},
    storeCount: 1,
    bestPrice: 10,
    worstPrice: 10,
    maxDiscount: discount,
    savings: 0,
    expiresAt: null,
  }) as unknown as DealGroup;

const giveaway = (id: string, expiry: string): Giveaway =>
  ({
    id,
    title: id,
    expiry,
    storeName: "Steam",
    dealUrl: "https://example.com",
  }) as Giveaway;

describe("deals rails", () => {
  it("keeps clock-dependent giveaway work out of static rails", () => {
    const staticRails = buildStaticDealRails({
      dealGroups: [deal("a", 20), deal("b", 80)],
      gamepass: [],
      playtests: [],
      isWishlisted: () => false,
    });

    expect(staticRails.bestDiscounts.map((group) => group.id)).toEqual(["b", "a"]);
    expect(staticRails).not.toHaveProperty("freeNow");
    expect(staticRails).not.toHaveProperty("endingSoon");
  });

  it("does not make the giveaway result filter clock-dependent unless expiry is active", () => {
    expect(giveawayFilterClock(false, 123_456)).toBe(0);
    expect(giveawayFilterClock(true, 123_456)).toBe(123_456);
  });

  it("derives free and ending-soon rails from the current clock", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    const rails = buildGiveawayRails(
      [
        giveaway("live", "2026-01-02T12:00:00Z"),
        giveaway("expired", "2026-01-01T11:00:00Z"),
      ],
      now,
    );

    expect(rails.freeNow.map((entry) => entry.id)).toEqual(["live"]);
    expect(rails.endingSoon.map((entry) => entry.id)).toEqual(["live"]);
  });
});
