import { describe, expect, it } from "vitest";
import {
  sameVirtualCollectionGeometry,
  VirtualCollection,
} from "./virtualCollection";

describe("VirtualCollection", () => {
  it("builds prefix offsets and binary-searches an exact visible range", () => {
    const collection = new VirtualCollection(
      ["a", "b", "c", "d", "e"],
      [20, 100, 30, 40, 10],
      { threshold: 2, overscan: 0, viewportHeight: 50 },
    );

    expect(collection.getSnapshot()).toEqual({
      active: true,
      itemCount: 5,
      startIndex: 0,
      endIndex: 2,
      totalHeight: 200,
      topSpacer: 0,
      bottomSpacer: 80,
    });

    collection.setViewport(20, 50);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 1,
      endIndex: 2,
      topSpacer: 20,
      bottomSpacer: 80,
    });

    // The viewport ends exactly at d's top, so d is not visible yet.
    collection.setViewport(95, 50);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 1,
      endIndex: 3,
      topSpacer: 20,
      bottomSpacer: 50,
    });

    collection.setViewport(150, 50);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 3,
      endIndex: 5,
      topSpacer: 150,
      bottomSpacer: 0,
    });
  });

  it("applies overscan as a slot count on both sides", () => {
    const collection = new VirtualCollection(
      ["a", "b", "c", "d", "e"],
      [20, 100, 30, 40, 10],
      { threshold: 2, overscan: 1, scrollTop: 95, viewportHeight: 50 },
    );

    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 0,
      endIndex: 4,
      topSpacer: 0,
      bottomSpacer: 10,
    });
  });

  it("renders every item without spacers at or below the threshold", () => {
    const collection = new VirtualCollection(["a", "b"], 25, {
      threshold: 2,
      viewportHeight: 100,
    });

    expect(collection.active).toBe(false);
    expect(collection.getSnapshot()).toEqual({
      active: false,
      itemCount: 2,
      startIndex: 0,
      endIndex: 2,
      totalHeight: 0,
      topSpacer: 0,
      bottomSpacer: 0,
    });
  });

  it("recalculates offsets and spacers after variable-height reports", () => {
    const collection = new VirtualCollection(["a", "b", "c"], 10, {
      threshold: 2,
      overscan: 0,
      viewportHeight: 30,
    });

    const grown = collection.reportHeight("b", 100);
    expect(grown.geometryChanged).toBe(true);
    expect(collection.getItemOffset("c")).toBe(110);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 0,
      endIndex: 2,
      totalHeight: 120,
      bottomSpacer: 10,
    });

    collection.reportHeight("a", 5);
    expect(collection.getItemOffset("c")).toBe(105);
    expect(collection.getSnapshot()).toMatchObject({ totalHeight: 115 });
  });

  it("compensates scrollTop only when an item above the viewport changes", () => {
    const collection = new VirtualCollection(["a", "b", "c", "d"], 50, {
      threshold: 2,
      overscan: 0,
      scrollTop: 100,
      viewportHeight: 100,
    });

    const above = collection.reportHeight("b", 100);
    expect(above.scrollAdjustment).toBe(50);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 2,
      endIndex: 4,
      topSpacer: 150,
      bottomSpacer: 0,
    });

    const below = collection.reportHeight("d", 100);
    expect(below.scrollAdjustment).toBe(0);
    expect(collection.getSnapshot()).toMatchObject({ totalHeight: 300, bottomSpacer: 0 });

    const anchored = collection.reportHeight("c", 80);
    expect(anchored.scrollAdjustment).toBe(0);
    expect(collection.getSnapshot().startIndex).toBe(2);

    const shrunk = collection.reportHeight("b", 10);
    expect(shrunk.scrollAdjustment).toBe(-90);
    expect(collection.getSnapshot()).toMatchObject({ startIndex: 2, endIndex: 4 });
  });

  it("keeps measured heights by key across reorder and filter changes", () => {
    const collection = new VirtualCollection(["a", "b", "c", "d", "e"], 50, {
      threshold: 1,
      overscan: 0,
      scrollTop: 150,
      viewportHeight: 50,
    });
    collection.reportHeight("c", 80);
    // Simulate the user returning to the same viewport anchor before a filter.
    collection.setViewport(190, 50);

    const filtered = collection.setItems(["x", "a", "b", "c", "d"], 50);
    expect(filtered.scrollAdjustment).toBe(40);
    expect(collection.getItemOffset("c")).toBe(150);
    expect(collection.getItemHeight("c")).toBe(80);

    const reordered = collection.setItems(["c", "d"], 50);
    expect(reordered.scrollAdjustment).toBe(-150);
    expect(collection.getItemOffset("c")).toBe(0);
    expect(collection.getItemHeight("c")).toBe(80);
  });

  it("clamps the viewport and scroll extent when items shrink or disappear", () => {
    const collection = new VirtualCollection(["a", "b", "c", "d", "e"], 100, {
      threshold: 1,
      overscan: 0,
      scrollTop: 450,
      viewportHeight: 200,
    });
    expect(collection.getSnapshot().topSpacer).toBe(300);

    const shrunkExtent = collection.reportHeight("e", 10);
    expect(shrunkExtent.scrollAdjustment).toBe(-90);
    expect(collection.getSnapshot().topSpacer).toBe(200);

    const filtered = collection.setItems(["a", "b"], 100);
    expect(filtered.scrollAdjustment).toBe(-210);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 0,
      endIndex: 2,
      topSpacer: 0,
      bottomSpacer: 0,
      totalHeight: 200,
    });

    collection.setItems([], 100);
    expect(collection.getSnapshot()).toMatchObject({
      itemCount: 0,
      startIndex: 0,
      endIndex: 0,
      totalHeight: 0,
    });
  });

  it("allows more scroll extent when the viewport shrinks", () => {
    const collection = new VirtualCollection(["a", "b", "c", "d", "e"], 100, {
      threshold: 1,
      overscan: 0,
      viewportHeight: 1_000,
    });
    expect(collection.getSnapshot().startIndex).toBe(0);

    collection.setViewport(400, 100);
    expect(collection.getSnapshot()).toMatchObject({
      startIndex: 4,
      endIndex: 5,
      topSpacer: 400,
      bottomSpacer: 0,
    });
  });

  it("resolves mounted or unmounted keys to clamped alignment offsets", () => {
    const collection = new VirtualCollection(["a", "b", "c"], [40, 100, 30], {
      threshold: 2,
      viewportHeight: 100,
    });

    expect(collection.scrollOffsetForKey("b", "nearest")).toBe(40);
    expect(collection.scrollOffsetForKey("b", "start")).toBe(40);
    expect(collection.scrollOffsetForKey("b", "center")).toBe(40);
    expect(collection.scrollOffsetForKey("c", "center")).toBe(70);
    expect(collection.scrollOffsetForKey("c", "start")).toBe(70);
    expect(collection.scrollOffsetForKey("a", "end")).toBe(0);
    expect(collection.scrollOffsetForKey("missing")).toBeNull();
  });

  it("updates threshold and overscan without losing measurements", () => {
    const collection = new VirtualCollection(["a", "b", "c"], 20, {
      threshold: 10,
      viewportHeight: 20,
    });
    collection.reportHeight("b", 50);

    collection.setOptions({ threshold: 2, overscan: 1 });
    expect(collection.getSnapshot()).toMatchObject({
      active: true,
      startIndex: 0,
      endIndex: 2,
      totalHeight: 90,
    });
    expect(collection.getItemHeight("b")).toBe(50);
  });

  it("ignores invalid heights and sub-pixel measurement noise", () => {
    const collection = new VirtualCollection(["a", "b"], 20, {
      threshold: 1,
      viewportHeight: 20,
    });

    expect(collection.reportHeight("a", Number.NaN).changed).toBe(false);
    expect(collection.reportHeight("a", -1).changed).toBe(false);
    expect(collection.reportHeight("missing", 50).changed).toBe(false);
    expect(collection.reportHeight("a", 20.25).changed).toBe(false);
    expect(collection.getItemHeight("a")).toBe(20);
    expect(collection.reportHeight("a", 21).changed).toBe(true);
  });

  it("rejects duplicate stable keys", () => {
    expect(
      () => new VirtualCollection(["same", "same"], 20, { threshold: 1 }),
    ).toThrow('duplicate key "same"');
  });

  it("compares only geometry that affects the rendered window", () => {
    const collection = new VirtualCollection(["a", "b", "c"], 20, {
      threshold: 1,
      overscan: 0,
      viewportHeight: 10,
    });
    const before = collection.getSnapshot();
    expect(collection.setViewport(1, 10).geometryChanged).toBe(false);
    expect(sameVirtualCollectionGeometry(before, collection.getSnapshot())).toBe(true);

    collection.reportHeight("c", 30);
    expect(sameVirtualCollectionGeometry(before, collection.getSnapshot())).toBe(false);
  });
});
