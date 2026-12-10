/** Typed descriptor registry for the edit-game draft.
 *
 *  Previously the draft keys lived in three loosely-typed `string` maps
 *  (`SECTION_DRAFT_KEYS`, `ALL_DRAFT_KEYS` and the controller's own
 *  `DRAFT_SETTERS` / snapshot objects). They are now derived from the single
 *  `DRAFT_FIELDS` registry below, so a key can never drift out of sync with
 *  its owning section (and the key union is inferred from the registry).
 */

export type EditAreaKey = "details" | "media" | "launch" | "compatibility";

export type DetailsSectionKey = "identity" | "storage" | "tags" | "ratings" | "catalog";
export type MediaSectionKey = "artwork" | "screenshots" | "videos" | "links";
export type LaunchSectionKey = "executable" | "options" | "automation" | "integrations";
export type CompatibilitySectionKey = "runner" | "graphics" | "tools" | "environment" | "maintenance";

export type EditSectionKey =
  | DetailsSectionKey
  | MediaSectionKey
  | LaunchSectionKey
  | CompatibilitySectionKey;

export const DEFAULT_SECTION: Record<EditAreaKey, EditSectionKey> = {
  details: "identity",
  media: "artwork",
  launch: "executable",
  compatibility: "runner",
};

/** Which navigation area owns a section. */
export const AREA_FOR_SECTION: Record<EditSectionKey, EditAreaKey> = {
  identity: "details",
  storage: "details",
  tags: "details",
  ratings: "details",
  catalog: "details",
  artwork: "media",
  screenshots: "media",
  videos: "media",
  links: "media",
  executable: "launch",
  options: "launch",
  automation: "launch",
  integrations: "launch",
  runner: "compatibility",
  graphics: "compatibility",
  tools: "compatibility",
  environment: "compatibility",
  maintenance: "compatibility",
};

interface DraftFieldDescriptor {
  readonly key: string;
  readonly section: EditSectionKey;
}

/**
 * The single source of truth for draft dirty-tracking and resets. Each field
 * declares the section that owns it; every other map is derived from here.
 */
export const DRAFT_FIELDS = [
  { key: "editName", section: "identity" },
  { key: "editDisplayName", section: "identity" },
  { key: "editPlayStatus", section: "identity" },
  { key: "editPlatform", section: "identity" },
  { key: "editVersion", section: "identity" },
  { key: "editReleaseDate", section: "identity" },
  { key: "editDeveloper", section: "identity" },
  { key: "editPublisher", section: "identity" },
  { key: "editDescription", section: "identity" },

  { key: "editSizeBytes", section: "storage" },
  { key: "editSizeRootPath", section: "storage" },
  { key: "editPlaytimeHours", section: "storage" },
  { key: "editPlaytimeMinutes", section: "storage" },
  { key: "editCost", section: "storage" },
  { key: "editCurrency", section: "storage" },

  { key: "editGenres", section: "tags" },
  { key: "editThemes", section: "tags" },
  { key: "editGameModes", section: "tags" },
  { key: "editPlayerPerspectives", section: "tags" },
  { key: "editStoryline", section: "tags" },

  { key: "editIgdbRating", section: "ratings" },
  { key: "editCriticRating", section: "ratings" },
  { key: "editTimeToBeatMain", section: "ratings" },
  { key: "editTimeToBeatExtra", section: "ratings" },
  { key: "editTimeToBeatComple", section: "ratings" },

  { key: "editCollection", section: "catalog" },
  { key: "editFranchise", section: "catalog" },
  { key: "editGameCategory", section: "catalog" },
  { key: "editReleaseStatus", section: "catalog" },
  { key: "editIsVr", section: "catalog" },
  { key: "editRecomp", section: "catalog" },
  { key: "editSimilarGamesNames", section: "catalog" },
  { key: "editAlternativeNames", section: "catalog" },
  { key: "editMetadataSource", section: "catalog" },
  { key: "editMetadataUrl", section: "catalog" },
  { key: "editReleases", section: "catalog" },
  { key: "editLanguageSupports", section: "catalog" },

  { key: "editIcon", section: "artwork" },
  { key: "editCover", section: "artwork" },
  { key: "editHero", section: "artwork" },
  { key: "editLogo", section: "artwork" },
  { key: "editCoverSource", section: "artwork" },
  { key: "editLogoSource", section: "artwork" },
  { key: "editScreenshots", section: "screenshots" },
  { key: "editVideos", section: "videos" },
  { key: "editWebsites", section: "links" },
  { key: "editSteamAppId", section: "links" },

  { key: "editPath", section: "executable" },
  { key: "editExtraExecutables", section: "executable" },
  { key: "editLaunchArguments", section: "options" },
  { key: "editRunAsAdmin", section: "options" },
  { key: "editShowSteamLaunchSelection", section: "options" },
  { key: "editPreLaunchScript", section: "automation" },
  { key: "editPreLaunchAdmin", section: "automation" },
  { key: "editPostExitScript", section: "automation" },
  { key: "editPostExitAdmin", section: "automation" },
  { key: "editCompanionApps", section: "automation" },

  { key: "editMo2LaunchEnabled", section: "integrations" },
  { key: "editMo2Profile", section: "integrations" },
  { key: "editMo2Executable", section: "integrations" },
  { key: "editMo2InstancePath", section: "integrations" },
  { key: "editUntracked", section: "integrations" },

  { key: "compatEnabled", section: "runner" },
  { key: "compatRunnerType", section: "runner" },
  { key: "compatCustomRunner", section: "runner" },
  { key: "compatPrefix", section: "runner" },
  { key: "compatArch", section: "runner" },
  { key: "compatWorkingDir", section: "runner" },
  { key: "compatOnlineFix", section: "runner" },
  { key: "compatWayland", section: "runner" },
  { key: "compatWow64", section: "runner" },
  { key: "compatLargeAddress", section: "runner" },
  { key: "compatAudioDriver", section: "runner" },
  { key: "compatWineDebug", section: "runner" },

  { key: "compatDxvk", section: "graphics" },
  { key: "compatVkd3d", section: "graphics" },
  { key: "compatVkd3dDescriptorHeap", section: "graphics" },
  { key: "compatDxvkAsync", section: "graphics" },
  { key: "compatNtsync", section: "graphics" },
  { key: "compatEsync", section: "graphics" },
  { key: "compatFsync", section: "graphics" },
  { key: "compatNvapi", section: "graphics" },
  { key: "compatUseSpecificGpu", section: "graphics" },
  { key: "compatDxvkHud", section: "graphics" },
  { key: "compatVirtualDesktop", section: "graphics" },
  { key: "compatVirtualDesktopRes", section: "graphics" },

  { key: "compatMangoHud", section: "tools" },
  { key: "compatMangoHudHidden", section: "tools" },
  { key: "compatUmu", section: "tools" },
  { key: "compatController", section: "tools" },
  { key: "compatAnticheat", section: "tools" },
  { key: "compatGameMode", section: "tools" },
  { key: "compatPrime", section: "tools" },
  { key: "compatGamescope", section: "tools" },
  { key: "compatGamescopeArgs", section: "tools" },
  { key: "compatGamescopeMode", section: "tools" },
  { key: "compatGamescopeGameWidth", section: "tools" },
  { key: "compatGamescopeGameHeight", section: "tools" },
  { key: "compatGamescopeWindowWidth", section: "tools" },
  { key: "compatGamescopeWindowHeight", section: "tools" },
  { key: "compatGamescopeFilter", section: "tools" },
  { key: "compatGamescopeFsrSharpness", section: "tools" },
  { key: "compatGamescopeFpsLimit", section: "tools" },
  { key: "compatGamescopeRefreshRate", section: "tools" },
  { key: "compatGamescopeAdaptiveSync", section: "tools" },
  { key: "compatGamescopeHdr", section: "tools" },
  { key: "compatGamescopeStretch", section: "tools" },
  { key: "compatGamescopeForceWindowsFullscreen", section: "tools" },

  { key: "compatEnvPairs", section: "environment" },
  { key: "compatDllPairs", section: "environment" },
  { key: "excludedGlobalEnv", section: "environment" },
  { key: "excludedGlobalDlls", section: "environment" },
  { key: "compatPreLaunch", section: "environment" },
] as const satisfies readonly DraftFieldDescriptor[];

export type DraftKey = (typeof DRAFT_FIELDS)[number]["key"];

const ALL_SECTIONS = Object.keys(AREA_FOR_SECTION) as EditSectionKey[];

export const SECTION_DRAFT_KEYS = Object.fromEntries(
  ALL_SECTIONS.map((section) => [
    section,
    DRAFT_FIELDS.filter((field) => field.section === section).map((field) => field.key),
  ]),
) as unknown as Record<EditSectionKey, readonly DraftKey[]>;

export const ALL_DRAFT_KEYS: readonly DraftKey[] = DRAFT_FIELDS.map((field) => field.key);
