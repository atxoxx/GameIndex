import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPersistentContext } from "./createPersistentContext";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  buildCustomThemeCss,
  detectMode,
  isValidThemeId,
  sanitizeCustomThemeColors,
  type CustomThemeColors,
  type CustomThemeMode,
} from "../utils/customTheme";
import { loadUiStyle } from "../styles/uiStyleLoader";
import { deferToIdle } from "../utils/idle";
import {
  GENERATED_APP_FONTS,
  type AppFontCategory,
  type GeneratedAppFontId,
} from "./appFonts.generated";

/**
 * Describes the "feel" of a theme so the UI can tag it with the right
 * emoji/label (e.g. "🎮 Vibrant", "🧘 Calm", "♿ High-Contrast").
 */
export type ThemeDescriptor = "vibrant" | "calm" | "high-contrast" | "minimal" | "adaptive";

export interface ThemeMeta {
  name: string;
  descriptor: ThemeDescriptor;
  author?: string;
  createdAt?: string;
  isCustom?: boolean;
}

export interface ThemeConfig {
  id: string;
  meta: ThemeMeta;
  /** Seed colors + resolved scheme. Present only on user-authored themes. */
  colors?: CustomThemeColors;
  mode?: CustomThemeMode;
}

export type UiStyleId = "classic" | "materialyou" | "steam" | "epic" | "modern" | "liquidglass";

export type AppFontId = "default" | "jakarta" | "outfit" | "system" | GeneratedAppFontId;

export type { AppFontCategory };

export interface AppFontConfig {
  id: AppFontId;
  /** Stable i18n key; font names stay readable in every locale. */
  nameKey: string;
  /** CSS font-family value, reused by the live preview cards. */
  stack: string;
  category: AppFontCategory;
  /** Shown with a "Popular" badge; `mostPopular` gets the highlighted one. */
  popular?: boolean;
  mostPopular?: boolean;
}

const UI_FALLBACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/**
 * Built-in choices: the brand pairing plus the two faces it is made of and the
 * OS stack. Optional families are generated from scripts/build-app-fonts.mjs
 * (see appFonts.generated.ts) so the CSS files, bundled woff2 files and this
 * registry can never drift apart.
 */
const BUILTIN_APP_FONTS: AppFontConfig[] = [
  {
    id: "default",
    nameKey: "settings.font.default",
    stack: `'Plus Jakarta Sans', ${UI_FALLBACK}`,
    category: "ui",
  },
  {
    id: "jakarta",
    nameKey: "settings.font.jakarta",
    stack: `'Plus Jakarta Sans', ${UI_FALLBACK}`,
    category: "ui",
  },
  {
    id: "outfit",
    nameKey: "settings.font.outfit",
    stack: `'Outfit', 'Plus Jakarta Sans', ${UI_FALLBACK}`,
    category: "geometric",
  },
  {
    id: "system",
    nameKey: "settings.font.system",
    stack: UI_FALLBACK,
    category: "ui",
  },
];

export const APP_FONTS: AppFontConfig[] = [
  ...BUILTIN_APP_FONTS,
  ...GENERATED_APP_FONTS.map((font) => ({
    id: font.id,
    nameKey: `settings.font.${font.id}`,
    stack: font.stack,
    category: font.category,
    popular: font.popular,
    mostPopular: font.mostPopular,
  })),
];

/** Filter chips order; the labels live in settings.font.category.*. */
export const APP_FONT_CATEGORIES: AppFontCategory[] = ["ui", "geometric", "gaming"];

export const DEFAULT_APP_FONT: AppFontId = "default";

export function isAppFontId(value: unknown): value is AppFontId {
  return typeof value === "string" && APP_FONTS.some((font) => font.id === value);
}

interface UiStyleConfig {
  id: UiStyleId;
  name: string;
  badge: string;
  desc: string;
  themeId: string;
}

export const UI_STYLES: UiStyleConfig[] = [
  {
    id: "classic",
    name: "Classic",
    badge: "Default",
    desc: "Original balanced gaming aesthetic with tactile borders and clean geometry.",
    themeId: "dark",
  },
  {
    id: "materialyou",
    name: "Material You 3",
    badge: "M3 Expressive",
    desc: "Expressive tonal containers, shape-morphing tiles, and springy M3 motion.",
    themeId: "materialyou",
  },
  {
    id: "steam",
    name: "Steam Client",
    badge: "Industrial CRT",
    desc: "Boxy valve chrome, recessed wells, and monospace CRT scanlines.",
    themeId: "steam",
  },
  {
    id: "epic",
    name: "Cyberdeck",
    badge: "Neon Terminal",
    desc: "Neon grid, HUD corner brackets, and glowing monospace rails.",
    themeId: "epic",
  },
  {
    id: "modern",
    name: "Fluent",
    badge: "Mica & Acrylic",
    desc: "Windows 11 Mica shell, acrylic flyouts, and accent-underline fields.",
    themeId: "modern",
  },
  {
    id: "liquidglass",
    name: "Liquid Glass",
    badge: "macOS Vibrancy",
    desc: "Vibrant curtain, squircle panes, and Aqua gel controls.",
    themeId: "liquidglass",
  },
];

/** Well-known built-in themes. */
const BUILTIN_THEMES: ThemeConfig[] = [
  {
    id: "adaptive",
    meta: { name: "Adaptive", descriptor: "adaptive" },
  },
  {
    id: "dark",
    meta: { name: "Classic", descriptor: "vibrant" },
  },
  {
    id: "materialyou",
    meta: { name: "Material You 3", descriptor: "vibrant" },
  },
  {
    id: "steam",
    meta: { name: "Steam Client", descriptor: "vibrant" },
  },
  {
    id: "epic",
    meta: { name: "Cyberdeck", descriptor: "minimal" },
  },
  {
    id: "modern",
    meta: { name: "Fluent", descriptor: "minimal" },
  },
  {
    id: "liquidglass",
    meta: { name: "Liquid Glass", descriptor: "vibrant" },
  },
  {
    id: "light",
    meta: { name: "Light Mode", descriptor: "minimal" },
  },
  {
    id: "nord",
    meta: { name: "Nord Ice", descriptor: "calm" },
  },
  {
    id: "cyberpunk",
    meta: { name: "Cyberpunk", descriptor: "vibrant" },
  },
  {
    id: "emerald",
    meta: { name: "Emerald", descriptor: "calm" },
  },
  {
    id: "dracula",
    meta: { name: "Dracula", descriptor: "vibrant" },
  },
  {
    id: "solarized",
    meta: { name: "Solarized", descriptor: "calm" },
  },
  {
    id: "tokyonight",
    meta: { name: "Tokyo Night", descriptor: "calm" },
  },
  {
    id: "gruvbox",
    meta: { name: "Gruvbox", descriptor: "minimal" },
  },
  {
    id: "catppuccin",
    meta: { name: "Catppuccin", descriptor: "vibrant" },
  },
  {
    id: "sunset",
    meta: { name: "Sunset", descriptor: "vibrant" },
  },
  {
    id: "oceanic",
    meta: { name: "Oceanic", descriptor: "calm" },
  },
  {
    id: "rosepine",
    meta: { name: "Rose Pine", descriptor: "minimal" },
  },
  {
    id: "synthwave",
    meta: { name: "Synthwave", descriptor: "vibrant" },
  },
  {
    id: "forest",
    meta: { name: "Forest", descriptor: "calm" },
  },
  {
    id: "desert",
    meta: { name: "Desert Mirage", descriptor: "minimal" },
  },
  {
    id: "aurora",
    meta: { name: "Aurora", descriptor: "vibrant" },
  },
  {
    id: "oled",
    meta: { name: "Midnight OLED", descriptor: "minimal" },
  },
  {
    id: "highcontrast",
    meta: { name: "High Contrast", descriptor: "high-contrast" },
  },
];

const STORAGE_KEY = "gamelib-theme";
const SYSTEM_SYNC_KEY = "gamelib-theme-system-sync";
const CUSTOM_THEMES_KEY = "gamelib-custom-themes";
const UI_STYLE_STORAGE_KEY = "gamelib-ui-style";
const APP_FONT_STORAGE_KEY = "gamelib-app-font";

// ── Helpers ────────────────────────────────────────────────────────────

// Parse cache keyed on the raw storage string: `loadCustomThemes` runs on
// mount and on every cross-window `storage` event for the custom-themes
// key, and re-parsing/re-sanitizing identical content minted fresh theme
// objects (and a fresh `themes` array + stylesheet rewrite) each time.
// Identical raw text always sanitizes to the identical result, so
// returning the cached array is behavior-preserving; any real change
// arrives as different raw text and misses the cache.
let customThemesCacheRaw: string | null | undefined;
let customThemesCache: ThemeConfig[] = [];

function loadCustomThemes(): ThemeConfig[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_KEY);
    if (raw === customThemesCacheRaw) return customThemesCache;
    if (!raw) {
      customThemesCacheRaw = raw;
      customThemesCache = [];
      return customThemesCache;
    }
    const parsed: Array<{ id?: string; meta?: ThemeMeta; colors?: unknown; mode?: string }> =
      JSON.parse(raw);
    const custom: ThemeConfig[] = [];
    for (const entry of parsed) {
      const colors = sanitizeCustomThemeColors(entry.colors);
      if (!entry.id || !isValidThemeId(entry.id) || !colors || !entry.meta?.name) continue;
      custom.push({
        id: entry.id,
        meta: { ...entry.meta, isCustom: true },
        colors,
        mode: entry.mode === "light" || entry.mode === "dark" ? entry.mode : detectMode(colors),
      });
    }
    customThemesCacheRaw = raw;
    customThemesCache = custom;
    return custom;
  } catch {
    return [];
  }
}

function applyTheme(themeId: string) {
  document.documentElement.setAttribute("data-theme", themeId);
}

function applyUiStyle(styleId: string) {
  document.documentElement.setAttribute("data-ui-style", styleId);
}

function applyAppFont(fontId: AppFontId) {
  document.documentElement.setAttribute("data-app-font", fontId);
}

function resolveSystemTheme(): "dark" | "light" {
  if (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-color-scheme: light)").matches
  ) {
    return "light";
  }
  return "dark";
}

function persistCustomThemes(themes: ThemeConfig[]) {
  try {
    const custom = themes.filter(
      (t) => t.meta.isCustom && !BUILTIN_THEMES.some((b) => b.id === t.id)
    );
    localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(custom));
  } catch {
    /* ignore */
  }
}

const CUSTOM_STYLE_EL_ID = "gamelib-custom-themes";

// ── Context type ───────────────────────────────────────────────────────

interface ThemeContextValue {
  /** Currently active theme id. */
  currentTheme: string;
  /** Switch to a theme by id. Persisted to localStorage. */
  setTheme: (themeId: string) => void;
  /** All available themes (builtin + custom). */
  themes: ThemeConfig[];
  /** Add a user-defined custom theme. */
  addCustomTheme: (theme: ThemeConfig) => void;
  /** Remove a user-defined custom theme. No-op on builtins. */
  removeCustomTheme: (themeId: string) => void;
  /** Whether the system-preference sync toggle is on. */
  systemSync: boolean;
  /** Toggle system preference sync. */
  setSystemSync: (on: boolean) => void;
  /** Currently active overall UI style id. */
  uiStyle: UiStyleId;
  /** Switch to a UI style by id. Persisted to localStorage. */
  setUiStyle: (styleId: UiStyleId) => void;
  /** Currently active app-wide font id. */
  appFont: AppFontId;
  /** Switch the app-wide font. Persisted to localStorage. */
  setAppFont: (fontId: AppFontId) => void;
}

const ThemeContext = createPersistentContext<ThemeContextValue | null>("__gamelib_theme_context__", null);

// ── Provider ───────────────────────────────────────────────────────────

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [customThemes, setCustomThemes] = useState<ThemeConfig[]>(loadCustomThemes);
  const themes = useMemo(() => [...BUILTIN_THEMES, ...customThemes], [customThemes]);

  const [systemSync, setSystemSyncState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SYSTEM_SYNC_KEY) === "true";
    } catch {
      return false;
    }
  });

  const [currentTheme, setCurrentThemeState] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || "dark";
    } catch {
      return "dark";
    }
  });

  const [uiStyle, setUiStyleState] = useState<UiStyleId>(() => {
    try {
      const saved = localStorage.getItem(UI_STYLE_STORAGE_KEY) as UiStyleId;
      if (saved && UI_STYLES.some((s) => s.id === saved)) return saved;
      return "classic";
    } catch {
      return "classic";
    }
  });

  const [appFont, setAppFontState] = useState<AppFontId>(() => {
    try {
      const saved = localStorage.getItem(APP_FONT_STORAGE_KEY);
      return isAppFontId(saved) ? saved : DEFAULT_APP_FONT;
    } catch {
      return DEFAULT_APP_FONT;
    }
  });

  // Monotonic token for in-flight UI-style pack loads: only the latest
  // requested style (local switch or cross-window change) may apply, so a
  // slower pack finishing last cannot overwrite a newer choice.
  const uiStyleRequestRef = useRef(0);

  // Apply theme on mount and on change
  useEffect(() => {
    applyTheme(currentTheme);
  }, [currentTheme]);

  // Apply UI style on mount and on change
  useEffect(() => {
    applyUiStyle(uiStyle);
  }, [uiStyle]);

  // Apply the typeface before secondary-window content paints.
  useEffect(() => {
    applyAppFont(appFont);
  }, [appFont]);

  // Custom themes live in localStorage, not in themes.css, so their token
  // blocks are generated and injected as a single runtime stylesheet.
  useEffect(() => {
    const blocks = themes
      .filter((t) => t.meta.isCustom && t.colors && isValidThemeId(t.id))
      .map((t) =>
        buildCustomThemeCss(t.id, t.colors as CustomThemeColors, t.mode ?? detectMode(t.colors as CustomThemeColors))
      );
    let el = document.getElementById(CUSTOM_STYLE_EL_ID) as HTMLStyleElement | null;
    if (blocks.length === 0) {
      el?.remove();
      return;
    }
    if (!el) {
      el = document.createElement("style");
      el.id = CUSTOM_STYLE_EL_ID;
      document.head.appendChild(el);
    }
    el.textContent = blocks.join("\n\n");
  }, [themes]);

  // Mirror the active theme to the backend kv store (get_theme /
  // set_theme) so the native splash window can apply the last-used
  // theme on next launch - it can't read this window's localStorage.
  //
  // Only the *initial* mirror is deferred off the boot effect flush (it is a
  // durable SQLite write that sits ahead of the library read the splash
  // reveal waits on, and its only consumer is the next launch). A later run
  // is a user-initiated theme change: those must persist immediately, or a
  // change followed by a quick quit would leave the splash on the old theme.
  const themeMirrorDeferredRef = useRef(false);
  useEffect(() => {
    const write = () =>
      invoke("set_theme", { theme: currentTheme }).catch(() => {
        /* non-fatal */
      });
    if (!themeMirrorDeferredRef.current) {
      themeMirrorDeferredRef.current = true;
      return deferToIdle(write, 2500);
    }
    write();
  }, [currentTheme]);

  // The overlay is a separate webview, so a theme switch made in the main
  // window is broadcast through the backend. The main window never receives
  // its own echo (the event is targeted at the overlay), and a matching value
  // bails out here, so the round-trip terminates in one hop.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    try {
      listen<string>("theme:changed", (event) => {
        const theme = event.payload;
        if (!theme || typeof theme !== "string" || !isValidThemeId(theme)) return;
        setCurrentThemeState((prev) => (prev === theme ? prev : theme));
        try {
          localStorage.setItem(STORAGE_KEY, theme);
        } catch {
          /* ignore */
        }
      })
        .then((fn) => {
          if (cancelled) {
            fn();
            return;
          }
          unlisten = fn;
        })
        .catch(() => {
          /* no Tauri runtime */
        });
    } catch {
      /* no Tauri runtime */
    }
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Cross-window sync: the overlay/detail windows are separate renderers that
  // share origin storage. A theme or UI-style switch made in the main window
  // must repaint already-open secondary windows immediately.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        const next = event.newValue;
        if (next && isValidThemeId(next)) {
          setCurrentThemeState((prev) => (prev === next ? prev : next));
        }
        return;
      }
      if (event.key === UI_STYLE_STORAGE_KEY) {
        const next = event.newValue as UiStyleId;
        if (next && UI_STYLES.some((style) => style.id === next)) {
          // Another window changed the style; load its pack here too before
          // repainting this renderer. A failed load keeps the current style
          // on screen instead of switching the attribute to an unloaded pack.
          const request = ++uiStyleRequestRef.current;
          void loadUiStyle(next)
            .then(() => {
              if (uiStyleRequestRef.current === request) {
                setUiStyleState((prev) => (prev === next ? prev : next));
              }
            })
            .catch(() => undefined);
        }
        return;
      }
      if (event.key === APP_FONT_STORAGE_KEY) {
        const next = event.newValue;
        const resolved = isAppFontId(next) ? next : DEFAULT_APP_FONT;
        setAppFontState((prev) => (prev === resolved ? prev : resolved));
        return;
      }
      if (event.key === CUSTOM_THEMES_KEY) {
        setCustomThemes(loadCustomThemes());
        return;
      }
      if (event.key === SYSTEM_SYNC_KEY) {
        setSystemSyncState(event.newValue === "true");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Listen for OS color-scheme changes when systemSync is on
  useEffect(() => {
    if (!systemSync) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => {
      const osTheme = resolveSystemTheme();
      setCurrentThemeState(osTheme);
      try {
        localStorage.setItem(STORAGE_KEY, osTheme);
      } catch {
        /* ignore */
      }
    };
    mq.addEventListener("change", handler);
    // Immediately sync to current OS preference
    handler();
    return () => mq.removeEventListener("change", handler);
  }, [systemSync]);

  const setTheme = useCallback(
    (themeId: string) => {
      setCurrentThemeState(themeId);
      try {
        localStorage.setItem(STORAGE_KEY, themeId);
      } catch {
        /* ignore */
      }
    },
    []
  );

  const setUiStyle = useCallback(
    (styleId: UiStyleId) => {
      // Load the pack before flipping the attribute, so the new geometry never
      // paints unstyled for a frame. Repeat switches share the import. Only
      // the latest request applies (and persists); a failed load keeps the
      // previous style on screen.
      const request = ++uiStyleRequestRef.current;
      void loadUiStyle(styleId)
        .then(() => {
          if (uiStyleRequestRef.current !== request) return;
          setUiStyleState(styleId);
          try {
            localStorage.setItem(UI_STYLE_STORAGE_KEY, styleId);
          } catch {
            /* ignore */
          }
        })
        .catch(() => {
          /* a missing pack keeps the previous style on screen */
        });
    },
    []
  );

  const setAppFont = useCallback((fontId: AppFontId) => {
    if (!isAppFontId(fontId)) return;
    setAppFontState(fontId);
    try {
      localStorage.setItem(APP_FONT_STORAGE_KEY, fontId);
    } catch {
      /* ignore */
    }
  }, []);

  const setSystemSync = useCallback(
    (on: boolean) => {
      setSystemSyncState(on);
      try {
        localStorage.setItem(SYSTEM_SYNC_KEY, String(on));
      } catch {
        /* ignore */
      }
      if (on) {
        const osTheme = resolveSystemTheme();
        setCurrentThemeState(osTheme);
        try {
          localStorage.setItem(STORAGE_KEY, osTheme);
        } catch {
          /* ignore */
        }
      }
    },
    []
  );

  const addCustomTheme = useCallback((theme: ThemeConfig) => {
    setCustomThemes((prev) => {
      const filtered = prev.filter((t) => t.id !== theme.id);
      const next = [...filtered, { ...theme, meta: { ...theme.meta, isCustom: true } }];
      persistCustomThemes(next);
      return next;
    });
  }, []);

  // Active theme behind a ref so `removeCustomTheme` keeps a stable
  // identity across theme switches (the context value still publishes
  // `currentTheme` itself, so consumers re-render on switch regardless).
  const currentThemeRef = useRef(currentTheme);
  currentThemeRef.current = currentTheme;

  const removeCustomTheme = useCallback((themeId: string) => {
    // Never remove builtins
    if (BUILTIN_THEMES.some((b) => b.id === themeId)) return;
    setCustomThemes((prev) => {
      const next = prev.filter((t) => t.id !== themeId);
      persistCustomThemes(next);
      return next;
    });
    // If the removed theme was active, fall back to dark
    if (currentThemeRef.current === themeId) {
      setTheme("dark");
    }
  }, [setTheme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      currentTheme,
      setTheme,
      themes,
      addCustomTheme,
      removeCustomTheme,
      systemSync,
      setSystemSync,
      uiStyle,
      setUiStyle,
      appFont,
      setAppFont,
    }),
    [currentTheme, setTheme, themes, addCustomTheme, removeCustomTheme, systemSync, setSystemSync, uiStyle, setUiStyle, appFont, setAppFont]
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

// ── Hook ───────────────────────────────────────────────────────────────

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}
