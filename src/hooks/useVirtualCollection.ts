import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  sameVirtualCollectionGeometry,
  VirtualCollection,
  type VirtualCollectionAlignment,
  type VirtualCollectionKey,
  type VirtualCollectionSnapshot,
} from "../utils/virtualCollection";

export interface ScrollToKeyOptions {
  align?: VirtualCollectionAlignment;
  behavior?: ScrollBehavior;
  /** Focus the mounted target through its data-virtual-key element. */
  focus?: boolean;
}

export interface UseVirtualCollectionOptions<TItem> {
  items: readonly TItem[];
  /**
   * Return a stable, unique key for every item. Keep this callback
   * referentially stable: the hook memoizes key/estimate arrays on it.
   */
  getItemKey: (item: TItem, index: number) => VirtualCollectionKey;
  /**
   * Initial slot height, or a per-item estimate resolver. Keep a function
   * resolver referentially stable for the same reason as `getItemKey`.
   */
  estimateHeight: number | ((item: TItem, index: number) => number);
  /** Virtualization starts when items.length is greater than this value. */
  threshold: number;
  /** Slots mounted before and after the visible range. Defaults to 2. */
  overscan?: number;
  /** `self` uses the container; `ancestor` finds the nearest scroll owner. */
  scrollOwner?: "self" | "ancestor";
  /** Changing this after mount resets the collection to its top. */
  resetKey?: string | number;
  /** Change when a render branch replaces the container DOM node. */
  containerKey?: string | number;
  /** Optional outer-height measurement (for gaps, margins, or compound rows). */
  measureItem?: (element: HTMLElement) => number;
}

export interface UseVirtualCollectionResult<TItem> {
  containerRef: RefObject<HTMLDivElement | null>;
  active: boolean;
  itemCount: number;
  startIndex: number;
  /** Exclusive. */
  endIndex: number;
  visibleItems: readonly TItem[];
  totalHeight: number;
  topSpacer: number;
  bottomSpacer: number;
  pendingFocusKey: VirtualCollectionKey | null;
  /** Stable callback-ref factory; attach it to each mounted item's outer node. */
  registerItem: (key: VirtualCollectionKey) => (element: HTMLElement | null) => void;
  /** Manual measurement path for adapters that cannot observe the row node. */
  reportHeight: (key: VirtualCollectionKey, height: number) => void;
  /** Scroll to a mounted or unmounted key. Returns false for an unknown key. */
  scrollToKey: (key: VirtualCollectionKey, options?: ScrollToKeyOptions) => boolean;
  clearPendingFocus: () => void;
  refresh: () => void;
}

interface CollectionRuntime {
  element: HTMLDivElement;
  owner: HTMLElement | Window;
  mode: "self" | "ancestor";
  containerKey: string | number | undefined;
  observer: ResizeObserver | null;
  onScroll: () => void;
  onResize: () => void;
}

interface ItemRegistration {
  callback: (element: HTMLElement | null) => void;
  element: HTMLElement | null;
}

interface ViewportGeometry {
  element: HTMLElement;
  owner: HTMLElement | Window;
}

function isWindow(target: HTMLElement | Window): target is Window {
  return target === window;
}

function findScrollContainer(element: HTMLElement): HTMLElement | Window {
  let node = element.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(style.overflowY)) return node;
    node = node.parentElement;
  }
  return window;
}

function resolveScrollOwner(
  element: HTMLElement,
  mode: "self" | "ancestor",
): HTMLElement | Window {
  return mode === "self" ? element : findScrollContainer(element);
}

function scheduleFrame(callback: () => void): number {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    return window.requestAnimationFrame(callback);
  }
  return window.setTimeout(callback, 16);
}

function cancelFrame(handle: number): void {
  if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
    window.cancelAnimationFrame(handle);
    return;
  }
  window.clearTimeout(handle);
}

function ownerScrollTop(owner: HTMLElement | Window): number {
  if (isWindow(owner)) return window.scrollY || window.pageYOffset || 0;
  return owner.scrollTop;
}

function setOwnerScrollTop(owner: HTMLElement | Window, scrollTop: number): void {
  if (!isWindow(owner)) {
    owner.scrollTop = scrollTop;
    return;
  }
  if (typeof window.scrollTo === "function") window.scrollTo(0, scrollTop);
}

function maxOwnerScrollTop(owner: HTMLElement | Window): number {
  if (!isWindow(owner)) return Math.max(0, owner.scrollHeight - owner.clientHeight);
  const root = document.documentElement;
  const body = document.body;
  const extent = Math.max(root?.scrollHeight ?? 0, body?.scrollHeight ?? 0);
  return Math.max(0, extent - window.innerHeight);
}

function scrollOwnerTo(
  owner: HTMLElement | Window,
  scrollTop: number,
  behavior: ScrollBehavior,
): void {
  const target = Math.min(maxOwnerScrollTop(owner), Math.max(0, scrollTop));
  if (behavior === "smooth" && typeof owner.scrollTo === "function") {
    owner.scrollTo({ top: target, behavior });
    return;
  }
  setOwnerScrollTop(owner, target);
}

/** Offset of the collection's top within its scroll owner's content box. */
function contentOffset(element: HTMLElement, owner: HTMLElement | Window): number {
  if (owner === element) return 0;
  const elementTop = element.getBoundingClientRect().top;
  if (isWindow(owner)) return elementTop + ownerScrollTop(owner);
  return elementTop - owner.getBoundingClientRect().top + ownerScrollTop(owner);
}

function readViewport(geometry: ViewportGeometry): { scrollTop: number; viewportHeight: number } {
  const { element, owner } = geometry;
  const rect = element.getBoundingClientRect();
  const viewportHeight = isWindow(owner)
    ? window.innerHeight
    : owner.clientHeight || owner.getBoundingClientRect().height || rect.height;
  const relativeTop = ownerScrollTop(owner) - contentOffset(element, owner);
  return {
    scrollTop: Math.max(0, relativeTop),
    viewportHeight: Math.max(0, viewportHeight),
  };
}

function measureElementHeight(
  element: HTMLElement,
  customMeasure?: (element: HTMLElement) => number,
): number {
  if (customMeasure) {
    const height = customMeasure(element);
    return Number.isFinite(height) && height >= 0 ? height : 0;
  }
  const rect = element.getBoundingClientRect();
  if (rect.height <= 0) return 0;
  const style = getComputedStyle(element);
  const marginTop = Number.parseFloat(style.marginTop) || 0;
  const marginBottom = Number.parseFloat(style.marginBottom) || 0;
  return rect.height + marginTop + marginBottom;
}

/**
 * Headless keyed virtualization for list, grid, grouped, and table adapters.
 *
 * The hook publishes only range/spacer geometry. Scroll movement inside the
 * same window updates the internal anchor without scheduling a React render.
 */
export function useVirtualCollection<TItem>(
  options: UseVirtualCollectionOptions<TItem>,
): UseVirtualCollectionResult<TItem> {
  const {
    items,
    getItemKey,
    estimateHeight,
    threshold,
    overscan = 2,
    scrollOwner = "ancestor",
    resetKey,
    containerKey,
    measureItem,
  } = options;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const keys = useMemo(
    () => items.map((item, index) => getItemKey(item, index)),
    [items, getItemKey],
  );
  const keySet = useMemo(() => new Set(keys), [keys]);
  const estimates = useMemo(() => {
    if (typeof estimateHeight === "number") return estimateHeight;
    return items.map((item, index) => estimateHeight(item, index));
  }, [items, estimateHeight]);

  const modelRef = useRef<VirtualCollection | null>(null);
  if (modelRef.current === null) {
    modelRef.current = new VirtualCollection(keys, estimates, {
      threshold,
      overscan,
    });
  }

  const [geometry, setGeometry] = useState<VirtualCollectionSnapshot>(
    () => modelRef.current!.getSnapshot(),
  );
  const [pendingFocusKey, setPendingFocusKey] = useState<VirtualCollectionKey | null>(null);

  const normalizedThreshold = Math.max(
    0,
    Math.floor(Number.isFinite(threshold) ? threshold : 0),
  );
  const active = items.length > normalizedThreshold;
  const activeRef = useRef(active);
  activeRef.current = active;
  const scrollOwnerRef = useRef(scrollOwner);
  scrollOwnerRef.current = scrollOwner;
  const containerKeyRef = useRef(containerKey);
  containerKeyRef.current = containerKey;
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const keySetRef = useRef(keySet);
  keySetRef.current = keySet;
  const estimatesRef = useRef(estimates);
  estimatesRef.current = estimates;
  const optionsRef = useRef({ threshold, overscan });
  optionsRef.current = { threshold, overscan };
  const syncInputsRef = useRef<{
    keys: readonly VirtualCollectionKey[];
    estimates: number | readonly number[];
    threshold: number;
    overscan: number;
  } | null>(null);
  const measureItemRef = useRef(measureItem);
  measureItemRef.current = measureItem;
  const geometryRef = useRef(geometry);
  const pendingFocusRef = useRef(pendingFocusKey);
  const runtimeRef = useRef<CollectionRuntime | null>(null);
  const registrationsRef = useRef(new Map<VirtualCollectionKey, ItemRegistration>());
  const elementKeysRef = useRef(new WeakMap<Element, VirtualCollectionKey>());
  const scrollFrameRef = useRef<number | null>(null);
  const refreshFrameRef = useRef<number | null>(null);
  const resetStateRef = useRef({ initialized: false, key: resetKey });

  function publishInternal(): void {
    const model = modelRef.current!;
    const next = model.getSnapshot();
    if (sameVirtualCollectionGeometry(geometryRef.current, next)) return;
    geometryRef.current = next;
    setGeometry(next);
  }

  function updatePendingFocusInternal(key: VirtualCollectionKey | null): void {
    pendingFocusRef.current = key;
    setPendingFocusKey((previous) => (previous === key ? previous : key));
  }

  function findFocusTargetInternal(key: VirtualCollectionKey): HTMLElement | null {
    const element = containerRef.current;
    if (!element) return null;
    const keyText = String(key);
    const marked = Array.from(
      element.querySelectorAll<HTMLElement>("[data-virtual-key]"),
    ).find((candidate) => candidate.dataset.virtualKey === keyText);
    if (marked) return marked;
    return registrationsRef.current.get(key)?.element ?? null;
  }

  function focusPendingInternal(): void {
    const key = pendingFocusRef.current;
    if (key === null) return;
    const target = findFocusTargetInternal(key);
    if (!target) return;
    target.focus({ preventScroll: true });
    const activeElement = target.ownerDocument.activeElement;
    if (activeElement === target || target.contains(activeElement)) {
      updatePendingFocusInternal(null);
    }
  }

  function syncViewportInternal(geometryTarget: ViewportGeometry | null): boolean {
    if (!geometryTarget) return false;
    const viewport = readViewport(geometryTarget);
    return modelRef.current!.setViewport(viewport.scrollTop, viewport.viewportHeight).geometryChanged;
  }

  function applyScrollAdjustmentInternal(delta: number): void {
    const runtime = runtimeRef.current;
    if (!runtime || delta === 0) return;
    const target = Math.min(
      maxOwnerScrollTop(runtime.owner),
      Math.max(0, ownerScrollTop(runtime.owner) + delta),
    );
    setOwnerScrollTop(runtime.owner, target);
    syncViewportInternal(runtime);
  }

  function synchronizeModelInternal(): void {
    const previousInputs = syncInputsRef.current;
    if (
      previousInputs &&
      previousInputs.keys === keysRef.current &&
      previousInputs.estimates === estimatesRef.current &&
      previousInputs.threshold === optionsRef.current.threshold &&
      previousInputs.overscan === optionsRef.current.overscan
    ) {
      return;
    }
    const model = modelRef.current!;
    model.setOptions(optionsRef.current);
    const report = model.setItems(keysRef.current, estimatesRef.current);
    syncInputsRef.current = {
      keys: keysRef.current,
      estimates: estimatesRef.current,
      ...optionsRef.current,
    };
    if (report.scrollAdjustment !== 0) applyScrollAdjustmentInternal(report.scrollAdjustment);
  }

  function reportHeightInternal(key: VirtualCollectionKey, height: number): void {
    synchronizeModelInternal();
    const report = modelRef.current!.reportHeight(key, height);
    if (report.scrollAdjustment !== 0) applyScrollAdjustmentInternal(report.scrollAdjustment);
    if (report.geometryChanged) publishInternal();
  }

  function resetScrollInternal(): void {
    const element = containerRef.current;
    if (!element) return;
    const owner = resolveScrollOwner(element, scrollOwnerRef.current);
    const target = Math.max(0, contentOffset(element, owner));
    setOwnerScrollTop(owner, Math.min(maxOwnerScrollTop(owner), target));
    syncViewportInternal({ element, owner });
  }

  function teardownRuntimeInternal(): void {
    if (scrollFrameRef.current !== null) {
      cancelFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    if (refreshFrameRef.current !== null) {
      cancelFrame(refreshFrameRef.current);
      refreshFrameRef.current = null;
    }
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.observer?.disconnect();
    runtime.owner.removeEventListener("scroll", runtime.onScroll);
    window.removeEventListener("resize", runtime.onResize);
    runtimeRef.current = null;
  }

  function scheduleRefreshInternal(): void {
    if (refreshFrameRef.current !== null) return;
    refreshFrameRef.current = scheduleFrame(() => {
      refreshFrameRef.current = null;
      refreshInternal();
    });
  }

  function refreshInternal(): void {
    synchronizeModelInternal();
    const runtime = runtimeRef.current;
    if (runtime) {
      let adjustment = 0;
      for (const [key, registration] of registrationsRef.current) {
        if (!registration.element) continue;
        const height = measureElementHeight(registration.element, measureItemRef.current);
        if (height <= 0) continue;
        adjustment += modelRef.current!.reportHeight(key, height).scrollAdjustment;
      }
      if (adjustment !== 0) applyScrollAdjustmentInternal(adjustment);
      syncViewportInternal(runtime);
    }
    publishInternal();
  }

  function ensureRuntimeInternal(): boolean {
    const element = containerRef.current;
    if (!activeRef.current || !element) {
      teardownRuntimeInternal();
      return false;
    }
    const owner = resolveScrollOwner(element, scrollOwnerRef.current);
    const current = runtimeRef.current;
    if (
      current &&
      current.element === element &&
      current.owner === owner &&
      current.mode === scrollOwnerRef.current &&
      current.containerKey === containerKeyRef.current
    ) {
      return false;
    }

    teardownRuntimeInternal();
    const onScroll = () => {
      if (scrollFrameRef.current !== null) return;
      scrollFrameRef.current = scheduleFrame(() => {
        scrollFrameRef.current = null;
        syncViewportInternal(runtimeRef.current);
        publishInternal();
      });
    };
    const onResize = () => scheduleRefreshInternal();
    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver((entries) => {
            for (const entry of entries) {
              const key = elementKeysRef.current.get(entry.target);
              if (key !== undefined) {
                const height = measureElementHeight(
                  entry.target as HTMLElement,
                  measureItemRef.current,
                );
                if (height > 0) reportHeightInternal(key, height);
              } else if (entry.target === element || entry.target === owner) {
                scheduleRefreshInternal();
              }
            }
          })
        : null;

    runtimeRef.current = {
      element,
      owner,
      mode: scrollOwnerRef.current,
      containerKey: containerKeyRef.current,
      observer,
      onScroll,
      onResize,
    };
    observer?.observe(element);
    if (owner !== element && !isWindow(owner)) observer?.observe(owner);
    for (const registration of registrationsRef.current.values()) {
      if (registration.element) observer?.observe(registration.element);
    }
    owner.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return true;
  }

  function pruneRegistrationsInternal(): void {
    const observer = runtimeRef.current?.observer;
    for (const [key, registration] of registrationsRef.current) {
      if (keySetRef.current.has(key)) continue;
      if (registration.element) {
        observer?.unobserve(registration.element);
        elementKeysRef.current.delete(registration.element);
      }
      registrationsRef.current.delete(key);
    }
  }

  function registerItemInternal(key: VirtualCollectionKey): (element: HTMLElement | null) => void {
    synchronizeModelInternal();
    const existing = registrationsRef.current.get(key);
    if (existing) return existing.callback;

    const registration: ItemRegistration = {
      element: null,
      callback: () => {},
    };
    registration.callback = (element) => {
      if (registration.element === element) return;
      const previous = registration.element;
      if (previous) {
        runtimeRef.current?.observer?.unobserve(previous);
        if (elementKeysRef.current.get(previous) === key) {
          elementKeysRef.current.delete(previous);
        }
      }
      registration.element = element;
      if (!element) return;
      elementKeysRef.current.set(element, key);
      runtimeRef.current?.observer?.observe(element);
      if (activeRef.current) {
        const height = measureElementHeight(element, measureItemRef.current);
        if (height > 0) reportHeightInternal(key, height);
      }
    };
    registrationsRef.current.set(key, registration);
    return registration.callback;
  }

  function scrollToKeyInternal(
    key: VirtualCollectionKey,
    scrollOptions: ScrollToKeyOptions,
  ): boolean {
    synchronizeModelInternal();
    const element = containerRef.current;
    if (!element) return false;
    const owner = resolveScrollOwner(element, scrollOwnerRef.current);
    const targetGeometry = { element, owner };
    syncViewportInternal(targetGeometry);
    const offset = modelRef.current!.scrollOffsetForKey(key, scrollOptions.align ?? "nearest");
    if (offset === null) return false;

    if (scrollOptions.focus) updatePendingFocusInternal(key);
    scrollOwnerTo(
      owner,
      contentOffset(element, owner) + offset,
      scrollOptions.behavior ?? "auto",
    );
    if ((scrollOptions.behavior ?? "auto") !== "smooth") {
      syncViewportInternal(targetGeometry);
    }
    publishInternal();
    focusPendingInternal();
    return true;
  }

  const registerItem = useCallback(
    (key: VirtualCollectionKey) => registerItemInternal(key),
    [],
  );
  const reportHeight = useCallback(
    (key: VirtualCollectionKey, height: number) => reportHeightInternal(key, height),
    [],
  );
  const refresh = useCallback(() => refreshInternal(), []);
  const scrollToKey = useCallback(
    (key: VirtualCollectionKey, scrollOptions: ScrollToKeyOptions = {}) =>
      scrollToKeyInternal(key, scrollOptions),
    [],
  );
  const clearPendingFocus = useCallback(() => updatePendingFocusInternal(null), []);

  // This layout-effect intentionally runs after every commit. Child ref
  // callbacks run first, so synchronizing here also handles a filtered item
  // mounting before the parent has reconciled its new key set.
  useLayoutEffect(() => {
    const resetState = resetStateRef.current;
    const initialMount = !resetState.initialized;
    const shouldReset = !initialMount && !Object.is(resetState.key, resetKey);
    resetState.initialized = true;
    resetState.key = resetKey;

    if (shouldReset) updatePendingFocusInternal(null);
    synchronizeModelInternal();
    if (
      pendingFocusRef.current !== null &&
      modelRef.current!.getItemIndex(pendingFocusRef.current) < 0
    ) {
      updatePendingFocusInternal(null);
    }
    const rebound = ensureRuntimeInternal();
    if (shouldReset) resetScrollInternal();
    else if (rebound) syncViewportInternal(runtimeRef.current);
    publishInternal();
    pruneRegistrationsInternal();
    focusPendingInternal();
  });

  useLayoutEffect(() => () => teardownRuntimeInternal(), []);

  const startIndex = active
    ? Math.min(geometry.startIndex, items.length)
    : 0;
  const endIndex = active
    ? Math.min(items.length, Math.max(startIndex, geometry.endIndex))
    : items.length;
  const visibleItems = useMemo(() => items.slice(startIndex, endIndex), [items, startIndex, endIndex]);

  return {
    containerRef,
    active,
    itemCount: items.length,
    startIndex,
    endIndex,
    visibleItems,
    totalHeight: active ? geometry.totalHeight : 0,
    topSpacer: active ? geometry.topSpacer : 0,
    bottomSpacer: active ? geometry.bottomSpacer : 0,
    pendingFocusKey,
    registerItem,
    reportHeight,
    scrollToKey,
    clearPendingFocus,
    refresh,
  };
}
