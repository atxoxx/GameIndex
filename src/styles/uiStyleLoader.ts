/**
 * Lazy UI-style packs.
 *
 * Each `[data-ui-style="…"]` pack deeply reshapes the shell (geometry,
 * surfaces, typography). Only one pack is ever active, so keeping all six
 * in the boot stylesheet cost ~310 KB of CSS parsing on every launch and
 * every secondary window.
 *
 * The active pack is loaded before the first React paint (main.tsx) and
 * again when the user switches style (ThemeContext), so the cascade keeps
 * the pack after `theme.css` / `themes.css` and nothing flashes.
 */

export type LoadableUiStyle =
  | "classic"
  | "materialyou"
  | "steam"
  | "epic"
  | "modern"
  | "liquidglass";

const LOADERS: Record<LoadableUiStyle, () => Promise<unknown>> = {
  classic: () => import("./ui-styles/classic.css"),
  materialyou: () => import("./ui-styles/materialyou.css"),
  steam: () => import("./ui-styles/steam.css"),
  epic: () => import("./ui-styles/epic.css"),
  modern: () => import("./ui-styles/modern.css"),
  liquidglass: () => import("./ui-styles/liquidglass.css"),
};

const pending = new Map<LoadableUiStyle, Promise<unknown>>();

function isLoadableUiStyle(value: unknown): value is LoadableUiStyle {
  return typeof value === "string" && value in LOADERS;
}

/** Load one style pack. Repeat calls share the same import. */
export function loadUiStyle(style: string): Promise<unknown> {
  const id: LoadableUiStyle = isLoadableUiStyle(style) ? style : "classic";
  const existing = pending.get(id);
  if (existing) return existing;
  const promise = LOADERS[id]().catch((error) => {
    pending.delete(id);
    throw error;
  });
  pending.set(id, promise);
  return promise;
}

/** Load the style saved for this install, falling back to classic. */
export function loadSavedUiStyle(): Promise<unknown> {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("gamelib-ui-style");
  } catch {
    /* storage unavailable: classic is the shipped default */
  }
  return loadUiStyle(saved ?? "classic");
}
