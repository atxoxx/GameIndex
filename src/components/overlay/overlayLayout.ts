import type {
  OverlayDensity,
  OverlayTickerLayout,
} from "../../context/OverlayContext";

/**
 * Reduced-HUD presentation presets.
 *
 * These live outside `OverlayContext` so the ticker component (whose context
 * module is mocked in tests) can import the labels/defaults without pulling in
 * the provider, and so the settings surfaces share one source of truth.
 */
export interface OverlayTickerLayoutOption {
  id: OverlayTickerLayout;
  labelKey: string;
  hintKey: string;
}

export const TICKER_LAYOUTS: OverlayTickerLayoutOption[] = [
  {
    id: "strip",
    labelKey: "overlay.layout.strip",
    hintKey: "overlay.layout.stripHint",
  },
  {
    id: "gauges",
    labelKey: "overlay.layout.gauges",
    hintKey: "overlay.layout.gaugesHint",
  },
];

export const DEFAULT_TICKER_LAYOUT: OverlayTickerLayout = "strip";

/**
 * Coerce an unknown persisted value to a valid preset. Older builds shipped
 * `single` and `minimal`; both collapse into the condensed strip, which now
 * covers their use cases.
 */
export function normalizeTickerLayout(
  value: unknown,
): OverlayTickerLayout {
  return value === "gauges" ? "gauges" : DEFAULT_TICKER_LAYOUT;
}

export const DENSITY_OPTIONS: {
  id: OverlayDensity;
  labelKey: string;
  hintKey: string;
}[] = [
  {
    id: "comfortable",
    labelKey: "overlay.density.comfortable",
    hintKey: "overlay.density.comfortableHint",
  },
  {
    id: "compact",
    labelKey: "overlay.density.compact",
    hintKey: "overlay.density.compactHint",
  },
];

export function normalizeDensity(value: unknown): OverlayDensity {
  return value === "compact" ? "compact" : "comfortable";
}

/**
 * Whether a ticker widget is enabled in an order array. The legacy combined
 * `session` key enables both split keys (`gameName` + `sessionClock`) so old
 * persisted lists keep rendering until they are migrated on save.
 */
export function tickerWidgetEnabled(list: readonly string[], key: string): boolean {
  if (list.includes(key)) return true;
  if ((key === "gameName" || key === "sessionClock") && list.includes("session")) return true;
  return false;
}

/** Enabled ticker widgets in display order (the order array, legacy `session` as-is). */
export function orderedTickerWidgets(list: readonly string[]): string[] {
  return [...list];
}

/**
 * Toggle a ticker widget in the order array, honouring the session split:
 * turning one split key off while legacy `session` is on keeps the other half.
 */
export function withTickerWidget(list: readonly string[], key: string, on: boolean): string[] {
  const hasLegacy = list.includes("session");
  let base = list.filter((entry) => entry !== "session" || key === "session");
  if (key === "gameName" || key === "sessionClock") {
    if (hasLegacy) {
      base = [];
      for (const entry of list) {
        if (entry === "session") {
          base.push("gameName", "sessionClock");
        } else if (!base.includes(entry)) {
          base.push(entry);
        }
      }
    }
    if (on) return base.includes(key) ? base : [...base, key];
    return base.filter((entry) => entry !== key);
  }
  if (on) return base.includes(key) ? base : [...base, key];
  return base.filter((entry) => entry !== key);
}

/** Move one enabled ticker widget up/down in the persisted order array. */
export function moveTickerWidget(list: readonly string[], key: string, dir: -1 | 1): string[] {
  const index = list.indexOf(key);
  if (index === -1) return [...list];
  const target = index + dir;
  if (target < 0 || target >= list.length) return [...list];
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
