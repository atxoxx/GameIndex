/**
 * One-click environment-variable preset bundles for the Env/DLL subtab.
 *
 * A `vars` preset toggles a fixed group of keys inside
 * `settings.customEnvironmentVariables`. Applying or removing a preset only
 * ever touches its own keys — every unrelated user variable is preserved
 * verbatim, so the manual add/remove flows in EnvDllSubtab stay the source
 * of truth for anything not covered by a preset.
 *
 * The one `setting` preset does not invent an env var: MangoHud's hidden
 * mode is already modelled by `CompatibilitySettings.mangohudHidden` (the
 * launcher appends `no_display` to the MangoHud config it builds), so its
 * chip mirrors that boolean instead of writing `MANGOHUD_CONFIG` itself.
 *
 * Deliberately NOT a preset: DXVK async (`DXVK_ASYNC=1`). It already has a
 * dedicated toggle (`enableDxvkAsync`, Graphics subtab), so a chip here
 * would only create a second, shadowing source of truth.
 *
 * Labels are plain strings kept next to the vars they set; the MangoHud
 * chip reuses the existing `compatibility.mangohudHidden` i18n keys. Swap
 * the remaining labels for i18n keys here (plus the dictionaries) when they
 * are added — the render site stays the same.
 */

export interface EnvVarsPreset {
  kind: "vars";
  id: string;
  label: string;
  /** Exact variables written to `customEnvironmentVariables` while active. */
  vars: Readonly<Record<string, string>>;
}

export interface EnvSettingPreset {
  kind: "setting";
  id: string;
  /** Existing i18n keys for the MangoHud-hidden toggle (Tools subtab). */
  labelKey: string;
  descKey: string;
  /** Boolean CompatibilitySettings field mirrored by this chip. */
  setting: "mangohudHidden";
}

export type EnvPreset = EnvVarsPreset | EnvSettingPreset;

export const ENV_PRESETS: readonly EnvPreset[] = [
  {
    kind: "vars",
    id: "disable-esync-fsync",
    label: "Disable esync/fsync",
    vars: { WINEESYNC: "0", WINEFSYNC: "0" },
  },
  {
    kind: "vars",
    id: "use-wined3d",
    label: "Use WineD3D",
    vars: { PROTON_USE_WINED3D: "1" },
  },
  {
    kind: "vars",
    id: "force-nvapi-off",
    label: "Force NVAPI off",
    // PROTON_DISABLE_NVAPI is the switch Proton/umu-launcher read (it also
    // stops the Proton script from force-setting DXVK_ENABLE_NVAPI=1);
    // DXVK_ENABLE_NVAPI=0 covers plain-Wine launches and overrides the
    // enableDxvkNvapi-derived value the backend sets earlier.
    vars: { PROTON_DISABLE_NVAPI: "1", DXVK_ENABLE_NVAPI: "0" },
  },
  {
    kind: "setting",
    id: "mangohud-hidden",
    labelKey: "compatibility.mangohudHidden",
    descKey: "compatibility.mangohudHiddenDesc",
    setting: "mangohudHidden",
  },
];

/** A vars preset is active only when every one of its variables matches. */
export function isEnvPresetActive(
  vars: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(vars).every(([key, value]) => env[key] === value);
}

/** Return a copy of `env` with the preset's variables set (others untouched). */
export function withEnvPreset(
  vars: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>,
): Record<string, string> {
  return { ...env, ...vars };
}

/** Return a copy of `env` with only the preset's variables removed. */
export function withoutEnvPreset(
  vars: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>>,
): Record<string, string> {
  const copy = { ...env };
  for (const key of Object.keys(vars)) delete copy[key];
  return copy;
}

/** `KEY=value · KEY=value` summary shown on a chip / in its tooltip. */
export function formatEnvPresetVars(vars: Readonly<Record<string, string>>): string {
  return Object.entries(vars)
    .map(([key, value]) => `${key}=${value}`)
    .join(" · ");
}
