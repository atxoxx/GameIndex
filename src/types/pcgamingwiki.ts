/**
 * PCGamingWiki data contracts shared by the Electron main-process parser and
 * the renderer's PCGamingWiki tab.
 *
 * The wiki stores facts in MediaWiki templates (`Video`, `Input`, `Game data`,
 * `System requirements`, …). The backend parses `action=parse` wikitext into
 * these normalized shapes so the UI never needs to understand wikitext.
 */

export type PcgwMatchMethod = "steamAppId" | "title" | "page" | "none";

export type PcgwStatusKind =
  | "yes"
  | "no"
  | "hackable"
  | "limited"
  | "na"
  | "unknown"
  | "always"
  | "varies"
  | "text";

export interface PcgwStatusValue {
  value: string;
  status: PcgwStatusKind;
}

export interface PcgwLink {
  label: string;
  url: string;
}

export interface PcgwFeatureExtra {
  label: string;
  value: string;
}

export interface PcgwFeature {
  key: string;
  label: string;
  value: string;
  status: PcgwStatusKind;
  notes?: string;
  extras?: PcgwFeatureExtra[];
}

export interface PcgwFeatureGroup {
  /** Stable id; known ids are translated by the renderer. */
  id: string;
  /** Optional server-provided title when the group is not a known id. */
  title?: string;
  items: PcgwFeature[];
}

export type PcgwBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "note"; tone: "info" | "good" | "bad" | "neutral"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "fixbox"; title: string; body: PcgwBlock[] };

export interface PcgwGuide {
  title: string;
  blocks: PcgwBlock[];
}

export interface PcgwCredit {
  name: string;
  note?: string;
}

export interface PcgwRelease {
  platform: string;
  date: string;
  note?: string;
}

export interface PcgwReception {
  source: string;
  score: string;
  slug?: string;
}

export interface PcgwTaxonomy {
  key: string;
  label: string;
  values: string[];
}

export interface PcgwIdentifier {
  key: string;
  label: string;
  value: string;
  url?: string;
}

export interface PcgwInfobox {
  developers: PcgwCredit[];
  publishers: PcgwCredit[];
  engines: PcgwCredit[];
  releases: PcgwRelease[];
  reception: PcgwReception[];
  taxonomy: PcgwTaxonomy[];
  identifiers: PcgwIdentifier[];
  steamAppId?: number;
  steamAppIdSide: number[];
  coverUrl?: string;
  license?: string;
  realAiLevel?: string;
}

export interface PcgwIntroduction {
  introduction?: string;
  releaseHistory?: string;
  currentState?: string;
}

export interface PcgwAvailabilityRow {
  store: string;
  storeUrl?: string;
  id?: string;
  drm: string[];
  notes?: string;
  features: string[];
  platforms: string[];
}

export interface PcgwDlcRow {
  name: string;
  notes?: string;
  platforms: string[];
  status?: string;
}

export interface PcgwPathEntry {
  platform: string;
  /** Display path with PCGW path templates expanded to readable placeholders. */
  path: string;
  kind: "folder" | "file" | "unknown";
  /** Absolute local path when it can be resolved for this host/OS. */
  resolvedPath?: string;
  notes?: string;
}

export interface PcgwLocalizationRow {
  language: string;
  interface: PcgwStatusValue;
  audio: PcgwStatusValue;
  subtitles: PcgwStatusValue;
  notes?: string;
  fan: boolean;
}

export interface PcgwRequirementSpec {
  label: string;
  value: string;
}

export interface PcgwRequirementsGroup {
  os: string;
  minimum: PcgwRequirementSpec[];
  recommended: PcgwRequirementSpec[];
  notes: PcgwBlock[];
}

export interface PcgwFeatureSection {
  features: PcgwFeature[];
  links: PcgwLink[];
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwInputSection {
  groups: PcgwFeatureGroup[];
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwNetworkSection {
  multiplayer: PcgwFeature[];
  connections: PcgwFeature[];
  ports: PcgwFeature[];
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwGameDataSection {
  configPaths: PcgwPathEntry[];
  savePaths: PcgwPathEntry[];
  xdg?: boolean;
  cloudSync: PcgwFeature[];
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwAvailabilitySection {
  rows: PcgwAvailabilityRow[];
  notes: PcgwBlock[];
}

export interface PcgwMonetizationSection {
  groups: PcgwFeatureGroup[];
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwDlcSection {
  rows: PcgwDlcRow[];
  notes: PcgwBlock[];
}

export interface PcgwLocalizationSection {
  rows: PcgwLocalizationRow[];
  notes: PcgwBlock[];
}

export interface PcgwRequirementsSection {
  groups: PcgwRequirementsGroup[];
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwGuideSection {
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwIssue {
  title: string;
  blocks: PcgwBlock[];
}

export interface PcgwFeatureNotes {
  features: PcgwFeature[];
  notes: PcgwBlock[];
}

export interface PcgwOtherInformation {
  api: PcgwFeatureNotes;
  middleware: PcgwFeatureNotes;
  aiUsage: PcgwFeatureNotes;
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwExtraSection {
  title: string;
  notes: PcgwBlock[];
  guides: PcgwGuide[];
}

export interface PcgwGameData {
  title: string;
  pageTitle: string;
  wikiUrl: string;
  pageId?: number;
  fetchedAt: number;
  infobox: PcgwInfobox;
  introduction?: PcgwIntroduction;
  lead: PcgwBlock[];
  availability: PcgwAvailabilitySection;
  monetization: PcgwMonetizationSection;
  dlc: PcgwDlcSection;
  gameData: PcgwGameDataSection;
  video: PcgwFeatureSection;
  input: PcgwInputSection;
  audio: PcgwFeatureSection;
  localization: PcgwLocalizationSection;
  network: PcgwNetworkSection;
  vr: PcgwFeatureSection;
  systemRequirements: PcgwRequirementsSection;
  essentialImprovements: PcgwGuideSection;
  issuesFixed: PcgwIssue[];
  issuesUnresolved: PcgwIssue[];
  otherInformation: PcgwOtherInformation;
  extraSections: PcgwExtraSection[];
}

export interface PcgwGameResponse {
  found: boolean;
  matchMethod: PcgwMatchMethod;
  pageTitle?: string;
  wikiUrl?: string;
  alternatives: string[];
  fetchedAt: number;
  data?: PcgwGameData;
}
