export type DownloadStep =
  | "checking"
  | "results"
  | "starting"
  | "error"
  | "fetching_metadata"
  | "file_selection"
  | "resolver_capture";

/** Result of a debrid cache probe for the selected magnet. */
export type CacheCheckStatus =
  | "idle"
  | "checking"
  | "cached"
  | "uncached"
  | "error";

/** How the results list is ordered. */
export type SortKey =
  | "recommended"
  | "date"
  | "source"
  | "relevance"
  | "name_asc"
  | "size_desc"
  | "size_asc"
  | "seeds"
  | "cached";

/** Debrid cache availability filter for the results list. */
export type CacheFilter = "all" | "cached";

/** Platform filter for the results list: "all" | "pc" | "console", or a
 *  real platform value (e.g. "PS2") — hence the widened string alias. */
export type PlatformFilter = string;

/** Download method filter for the results list. */
export type DownloadTypeFilter = "all" | "torrent" | "magnet" | "direct";

import type { DownloadSearchResult } from "../../types/plugins";
import type { VersionComparisonResult } from "../../utils/gameVersions";

/** A search match (source or plugin) plus a stable id (assigned per
 *  search) so selection survives re-sorting of the list. Plugin items
 *  extend the shape with `provider: "plugin"` + their extra fields. */
export type DisplayMatch = DownloadSearchResult & {
  id: string;
  /** Number of duplicate listings folded into this row by
   *  `mergeDuplicateResults` (1 = no duplicates were present). */
  mirrorCount?: number;
};

/** Option item for the download source selection / filter controls. */
export interface SourceFilterOption {
  id: string;
  label: string;
  count: number;
  provider?: "source" | "plugin" | "all";
}

/**
 * The bits of a result needed to answer "is this already downloaded?".
 * `title` is the release title, `matchTitle` the plugin's clean name, and
 * `infohash` the torrent identity that survives renames.
 */
type DownloadLookupTarget = Pick<
  DownloadSearchResult,
  "title" | "matchTitle" | "infohash"
>;

export type IsDownloaded = (match: DownloadLookupTarget) => boolean;

/** Intelligently extracted scene, group, version, and edition metadata from a release title. */
export interface ParsedReleaseMeta {
  cleanTitle: string;
  group?: string;
  version?: string;
  versionComparison?: VersionComparisonResult;
  edition?: string;
  languages?: string[];
  isMultiPart?: boolean;
  partCount?: number;
}

/** Mirror option representation for multi-hoster releases. */
export interface MirrorOption {
  index: number;
  uri: string;
  label: string;
  hostName: string;
  isMagnet: boolean;
  isTorrentFile: boolean;
  isDirect: boolean;
  needsBrowser: boolean;
}

/** Category filter for selective file download tree. */
export type FileCategoryFilter =
  | "all"
  | "executable"
  | "archive"
  | "disc"
  | "media"
  | "data";

