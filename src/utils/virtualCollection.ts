/**
 * Keyed, variable-height geometry for virtual collections.
 *
 * This module deliberately knows nothing about the DOM or React. A collection
 * is an ordered list of stable string keys; each key occupies one measured (or
 * initially estimated) vertical slot. Slots can represent a list row, a grid
 * row, a timeline group, or a compound native-table row.
 */

export type VirtualCollectionKey = string;

export interface VirtualCollectionOptions {
  /** Virtualization starts when itemCount is greater than this value. */
  threshold: number;
  /** Number of slots mounted before and after the visible range. */
  overscan?: number;
  scrollTop?: number;
  viewportHeight?: number;
}

export interface VirtualCollectionSnapshot {
  active: boolean;
  itemCount: number;
  /** Inclusive start index. */
  startIndex: number;
  /** Exclusive end index. */
  endIndex: number;
  totalHeight: number;
  topSpacer: number;
  bottomSpacer: number;
}

export interface VirtualCollectionItemsReport {
  changed: boolean;
  geometryChanged: boolean;
  /** Scroll-top delta needed to keep the previous viewport anchor. */
  scrollAdjustment: number;
  snapshot: VirtualCollectionSnapshot;
}

export interface VirtualCollectionViewportReport {
  geometryChanged: boolean;
  snapshot: VirtualCollectionSnapshot;
}

export interface VirtualCollectionHeightReport {
  changed: boolean;
  geometryChanged: boolean;
  /** Actual scroll-top delta, including anchor compensation or extent clamping. */
  scrollAdjustment: number;
  snapshot: VirtualCollectionSnapshot;
}

export type VirtualCollectionAlignment = "start" | "end" | "center" | "nearest";

const HEIGHT_EPSILON = 0.5;

function nonNegative(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

function checkedEstimate(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError("Virtual collection height estimates must be finite and greater than zero.");
  }
  return value;
}

function sameKeys(left: readonly VirtualCollectionKey[], right: readonly VirtualCollectionKey[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Compare only fields that can change the rendered window or spacer sizes. */
export function sameVirtualCollectionGeometry(
  left: VirtualCollectionSnapshot,
  right: VirtualCollectionSnapshot,
): boolean {
  return (
    left.active === right.active &&
    left.itemCount === right.itemCount &&
    left.startIndex === right.startIndex &&
    left.endIndex === right.endIndex &&
    left.totalHeight === right.totalHeight &&
    left.topSpacer === right.topSpacer &&
    left.bottomSpacer === right.bottomSpacer
  );
}

/**
 * Mutable geometry store. Mutations return reports so the React adapter can
 * apply scroll compensation and publish only when rendered geometry changes.
 */
export class VirtualCollection {
  private threshold: number;
  private overscan: number;
  private keys: VirtualCollectionKey[] = [];
  private heights = new Float64Array(0);
  /** offsets[i] is the top of item i; offsets[itemCount] is the total extent. */
  private offsets = new Float64Array(1);
  private indexByKey = new Map<VirtualCollectionKey, number>();
  private measuredHeights = new Map<VirtualCollectionKey, number>();
  private scrollTop = 0;
  private viewportHeight = 0;
  private anchorIndex = 0;
  private anchorOffset = 0;
  private snapshot: VirtualCollectionSnapshot = {
    active: false,
    itemCount: 0,
    startIndex: 0,
    endIndex: 0,
    totalHeight: 0,
    topSpacer: 0,
    bottomSpacer: 0,
  };

  constructor(
    keys: readonly VirtualCollectionKey[],
    estimateHeight: number | readonly number[],
    options: VirtualCollectionOptions,
  ) {
    this.threshold = Math.max(0, Math.floor(nonNegative(options.threshold)));
    this.overscan = Math.max(0, Math.floor(nonNegative(options.overscan ?? 2)));
    this.setItems(keys, estimateHeight);
    this.setViewport(options.scrollTop ?? 0, options.viewportHeight ?? 0);
  }

  get active(): boolean {
    return this.snapshot.active;
  }

  getSnapshot(): VirtualCollectionSnapshot {
    return this.snapshot;
  }

  /** Update threshold/overscan without discarding keyed measurements. */
  setOptions(options: Pick<VirtualCollectionOptions, "threshold" | "overscan">): VirtualCollectionViewportReport {
    this.threshold = Math.max(0, Math.floor(nonNegative(options.threshold)));
    this.overscan = Math.max(0, Math.floor(nonNegative(options.overscan ?? 2)));
    this.scrollTop = this.clampScrollTop(this.scrollTop);
    this.updateAnchor();
    const nextSnapshot = this.calculateSnapshot();
    const geometryChanged = !sameVirtualCollectionGeometry(this.snapshot, nextSnapshot);
    this.snapshot = nextSnapshot;
    return { geometryChanged, snapshot: nextSnapshot };
  }

  getItemIndex(key: VirtualCollectionKey): number {
    return this.indexByKey.get(key) ?? -1;
  }

  getItemHeight(key: VirtualCollectionKey): number {
    const index = this.getItemIndex(key);
    return index < 0 ? 0 : this.heights[index];
  }

  getItemOffset(key: VirtualCollectionKey): number {
    const index = this.getItemIndex(key);
    return index < 0 ? 0 : this.offsets[index];
  }

  /**
   * Replace the ordered keys while retaining measured heights for surviving
   * keys. If the old viewport anchor survives, scrollTop moves with it.
   */
  setItems(
    keys: readonly VirtualCollectionKey[],
    estimateHeight: number | readonly number[],
  ): VirtualCollectionItemsReport {
    const changed = !sameKeys(this.keys, keys);
    const oldScrollTop = this.scrollTop;
    const oldAnchorKey =
      this.keys.length > 0 && this.anchorIndex >= 0 && this.anchorIndex < this.keys.length
        ? this.keys[this.anchorIndex]
        : null;

    const nextIndexByKey = new Map<VirtualCollectionKey, number>();
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      if (nextIndexByKey.has(key)) {
        throw new Error(`Virtual collection keys must be unique; duplicate key "${key}".`);
      }
      nextIndexByKey.set(key, index);
    }

    const fallbackEstimate =
      typeof estimateHeight === "number" ? checkedEstimate(estimateHeight) : 0;

    if (!changed) {
      let estimatesChanged = false;
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        if (this.measuredHeights.has(key)) continue;
        const estimate = Array.isArray(estimateHeight) ? estimateHeight[index] : fallbackEstimate;
        if (this.heights[index] !== checkedEstimate(estimate)) {
          estimatesChanged = true;
          break;
        }
      }
      if (!estimatesChanged) {
        return {
          changed: false,
          geometryChanged: false,
          scrollAdjustment: 0,
          snapshot: this.snapshot,
        };
      }
    }

    const nextHeights = new Float64Array(keys.length);
    for (let index = 0; index < keys.length; index += 1) {
      const key = keys[index];
      const measured = this.measuredHeights.get(key);
      if (measured !== undefined) {
        nextHeights[index] = measured;
      } else {
        const estimate = Array.isArray(estimateHeight) ? estimateHeight[index] : fallbackEstimate;
        nextHeights[index] = checkedEstimate(estimate);
      }
    }

    const nextOffsets = new Float64Array(keys.length + 1);
    for (let index = 0; index < keys.length; index += 1) {
      nextOffsets[index + 1] = nextOffsets[index] + nextHeights[index];
    }

    this.keys = [...keys];
    this.indexByKey = nextIndexByKey;
    this.heights = nextHeights;
    this.offsets = nextOffsets;

    const nextAnchorIndex = oldAnchorKey === null ? -1 : (nextIndexByKey.get(oldAnchorKey) ?? -1);
    if (nextAnchorIndex >= 0) {
      this.scrollTop = nextOffsets[nextAnchorIndex] + this.anchorOffset;
    }
    this.scrollTop = this.clampScrollTop(this.scrollTop);
    this.updateAnchor();

    const nextSnapshot = this.calculateSnapshot();
    const geometryChanged = !sameVirtualCollectionGeometry(this.snapshot, nextSnapshot);
    this.snapshot = nextSnapshot;
    return {
      changed,
      geometryChanged,
      scrollAdjustment: this.scrollTop - oldScrollTop,
      snapshot: nextSnapshot,
    };
  }

  /** Update the viewport and clamp it to the current collection extent. */
  setViewport(scrollTop: number, viewportHeight: number): VirtualCollectionViewportReport {
    this.viewportHeight = nonNegative(viewportHeight);
    this.scrollTop = this.clampScrollTop(nonNegative(scrollTop));
    this.updateAnchor();
    const nextSnapshot = this.calculateSnapshot();
    const geometryChanged = !sameVirtualCollectionGeometry(this.snapshot, nextSnapshot);
    this.snapshot = nextSnapshot;
    return { geometryChanged, snapshot: nextSnapshot };
  }

  /** Record a measured height, compensating for growth/shrinkage above the viewport. */
  reportHeight(key: VirtualCollectionKey, height: number): VirtualCollectionHeightReport {
    const index = this.getItemIndex(key);
    if (index < 0 || !Number.isFinite(height) || height < 0) {
      return {
        changed: false,
        geometryChanged: false,
        scrollAdjustment: 0,
        snapshot: this.snapshot,
      };
    }

    const previousHeight = this.heights[index];
    if (Math.abs(previousHeight - height) < HEIGHT_EPSILON) {
      this.measuredHeights.set(key, previousHeight);
      return {
        changed: false,
        geometryChanged: false,
        scrollAdjustment: 0,
        snapshot: this.snapshot,
      };
    }

    const delta = height - previousHeight;
    const previousScrollTop = this.scrollTop;
    this.heights[index] = height;
    this.measuredHeights.set(key, height);
    this.rebuildOffsets();

    // The anchor is the slot visible at the viewport's top edge. Changing a
    // preceding slot must move scrollTop by exactly the same delta so that the
    // anchored content does not jump under the user's eyes.
    const scrollAdjustment = index < this.anchorIndex ? delta : 0;
    if (scrollAdjustment !== 0) this.scrollTop += scrollAdjustment;
    this.scrollTop = this.clampScrollTop(this.scrollTop);
    this.updateAnchor();

    const nextSnapshot = this.calculateSnapshot();
    const geometryChanged = !sameVirtualCollectionGeometry(this.snapshot, nextSnapshot);
    this.snapshot = nextSnapshot;
    return {
      changed: true,
      geometryChanged,
      scrollAdjustment: this.scrollTop - previousScrollTop,
      snapshot: nextSnapshot,
    };
  }

  /** Resolve a key to a clamped relative scroll offset, even when unmounted. */
  scrollOffsetForKey(
    key: VirtualCollectionKey,
    alignment: VirtualCollectionAlignment = "nearest",
  ): number | null {
    const index = this.getItemIndex(key);
    if (index < 0) return null;
    const top = this.offsets[index];
    const bottom = top + this.heights[index];
    const viewportHeight = this.viewportHeight;
    let target = this.scrollTop;

    if (alignment === "start") {
      target = top;
    } else if (alignment === "end") {
      target = bottom - viewportHeight;
    } else if (alignment === "center") {
      target = top - (viewportHeight - this.heights[index]) / 2;
    } else if (top < this.scrollTop) {
      target = top;
    } else if (bottom > this.scrollTop + viewportHeight) {
      target = bottom - viewportHeight;
    }

    return this.clampScrollTop(target);
  }

  clampScrollTop(scrollTop: number): number {
    const maxScrollTop = Math.max(0, this.offsets[this.keys.length] - this.viewportHeight);
    return Math.min(maxScrollTop, nonNegative(scrollTop));
  }

  private rebuildOffsets(): void {
    for (let index = 0; index < this.keys.length; index += 1) {
      this.offsets[index + 1] = this.offsets[index] + this.heights[index];
    }
  }

  private updateAnchor(): void {
    if (this.keys.length === 0) {
      this.anchorIndex = 0;
      this.anchorOffset = 0;
      return;
    }
    this.anchorIndex = this.findItemAtOffset(this.scrollTop);
    this.anchorOffset = this.scrollTop - this.offsets[this.anchorIndex];
  }

  /** Binary search for the slot containing an offset (clamped at the ends). */
  private findItemAtOffset(offset: number): number {
    let low = 0;
    let high = this.keys.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (this.offsets[middle + 1] <= offset) low = middle + 1;
      else high = middle;
    }
    return Math.min(this.keys.length - 1, low);
  }

  /** Binary search for the first prefix offset greater than or equal to a value. */
  private findFirstOffsetAtLeast(offset: number): number {
    let low = 0;
    let high = this.keys.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      if (this.offsets[middle] >= offset) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  private calculateSnapshot(): VirtualCollectionSnapshot {
    const itemCount = this.keys.length;
    const active = itemCount > this.threshold;
    if (!active || itemCount === 0) {
      return {
        active,
        itemCount,
        startIndex: 0,
        endIndex: itemCount,
        totalHeight: 0,
        topSpacer: 0,
        bottomSpacer: 0,
      };
    }

    const visibleTop = this.scrollTop;
    const visibleBottom = visibleTop + this.viewportHeight;
    const firstVisible = this.findItemAtOffset(visibleTop);
    const firstEnd = this.findFirstOffsetAtLeast(visibleBottom);
    const endVisible = firstEnd > firstVisible ? firstEnd : firstVisible + 1;
    const startIndex = Math.max(0, firstVisible - this.overscan);
    const endIndex = Math.min(itemCount, endVisible + this.overscan);
    const topSpacer = this.offsets[startIndex];
    const totalHeight = this.offsets[itemCount];
    return {
      active,
      itemCount,
      startIndex,
      endIndex,
      totalHeight,
      topSpacer,
      bottomSpacer: totalHeight - this.offsets[endIndex],
    };
  }
}
