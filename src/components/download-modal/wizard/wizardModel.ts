import type { DisplayMatch } from "../types";
import type { MetadataBasis } from "../../../types/plugins";
import { parseVersionFromTitle } from "../../../utils/gameVersions";
import {
  browserOnlyHoster,
  classifyUri,
  extractMirrors,
  hostLabelForUri,
} from "../helpers";

export type WizardStep = "site" | "release" | "download";

export type ReleaseActionKind = "browser" | "magnet" | "torrent" | "direct" | "web";

export interface ReleaseAction {
  kind: ReleaseActionKind;
  uri: string;
  label: string;
  hostName: string;
  needsBrowser: boolean;
}

const WIZARD_STRONG_MATCH_SCORE = 0.4;

export function isWeakRelease(match: { matchScore: number }): boolean {
  return !Number.isFinite(match.matchScore) || match.matchScore < WIZARD_STRONG_MATCH_SCORE;
}

export function isStrongRelease(match: { matchScore: number }): boolean {
  return !isWeakRelease(match);
}

const BASIS_RANK: Record<MetadataBasis, number> = {
  exact: 4,
  stated: 3,
  inferred: 2,
  unknown: 1,
};

export function basisRank(kind: MetadataBasis | undefined): number {
  return BASIS_RANK[kind ?? "unknown"];
}

export function sizeBasisOf(match: Pick<DisplayMatch, "fileSize" | "sizeKind">): MetadataBasis {
  const hasSize = Boolean(match.fileSize?.trim());
  if (!hasSize) return "unknown";
  return match.sizeKind ?? "stated";
}

export interface VersionDisplay {
  value: string | null;
  kind: MetadataBasis;
}

/** Explicit plugin version wins; a title-derived version is labelled inferred. */
export function versionInfoOf(
  match: Pick<DisplayMatch, "title" | "version" | "versionKind">,
): VersionDisplay {
  const explicit = match.version?.trim();
  if (explicit) {
    return {
      value: explicit,
      kind: match.versionKind ?? "stated",
    };
  }
  const inferred = parseVersionFromTitle(match.title)?.trim() || null;
  if (inferred) {
    return {
      value: inferred,
      kind: match.versionKind ?? "inferred",
    };
  }
  return { value: null, kind: "unknown" };
}

export function basisLabelKey(kind: MetadataBasis): string {
  switch (kind) {
    case "exact":
      return "downloadModal.metaExact";
    case "stated":
      return "downloadModal.metaStated";
    case "inferred":
      return "downloadModal.metaInferred";
    default:
      return "downloadModal.metaUnknown";
  }
}

export function detailKeyOf(match: Pick<DisplayMatch, "pluginId" | "pluginResultId" | "detailUrl" | "title">): string {
  const identity = match.pluginResultId?.trim() || match.detailUrl?.trim() || match.title?.trim() || "";
  return `${match.pluginId ?? ""}\u0000${identity}`;
}

export function siteKeyOfMatch(match: DisplayMatch): string {
  if (match.provider !== "plugin") return "sources";
  return match.pluginId?.trim() || match.sourceId || match.sourceName || "plugin";
}

/** Merge lazy detail fields into the already-displayed row without changing id. */
export function mergeDetailResult(existing: DisplayMatch, detail: DisplayMatch): DisplayMatch {
  const detailSizeKind = sizeBasisOf(detail);
  const existingSizeKind = sizeBasisOf(existing);
  const takeDetailSize =
    Boolean(detail.fileSize?.trim()) &&
    (basisRank(detailSizeKind) > basisRank(existingSizeKind) || !existing.fileSize?.trim());
  const fileSize = takeDetailSize ? detail.fileSize : existing.fileSize;
  const sizeKind = takeDetailSize ? detailSizeKind : existingSizeKind;

  const detailVersion = versionInfoOf(detail);
  const existingVersion = versionInfoOf(existing);
  const takeDetailVersion =
    Boolean(detailVersion.value) &&
    (basisRank(detailVersion.kind) > basisRank(existingVersion.kind) ||
      !existingVersion.value);

  const uris = [...(existing.uris ?? [])];
  for (const uri of detail.uris ?? []) {
    if (uri && !uris.includes(uri)) uris.push(uri);
  }

  const pick = <T>(a: T | null | undefined, b: T | null | undefined): T | null | undefined =>
    a === null || a === undefined || a === "" ? b : a;

  return {
    ...existing,
    title: detail.title?.trim() ? detail.title : existing.title,
    matchTitle: pick(existing.matchTitle, detail.matchTitle) ?? existing.matchTitle,
    fileSize: fileSize ?? "",
    sizeKind,
    version: takeDetailVersion ? detailVersion.value ?? undefined : existing.version,
    versionKind: takeDetailVersion ? detailVersion.kind : existingVersion.kind,
    uris,
    magnet: pick(existing.magnet, detail.magnet) ?? existing.magnet,
    torrentUrl: pick(existing.torrentUrl, detail.torrentUrl) ?? existing.torrentUrl,
    browserUrl: pick(existing.browserUrl, detail.browserUrl) ?? existing.browserUrl,
    referer: pick(existing.referer, detail.referer) ?? existing.referer,
    detailUrl: pick(existing.detailUrl, detail.detailUrl) ?? existing.detailUrl,
    uploadDate: pick(existing.uploadDate, detail.uploadDate) ?? existing.uploadDate,
    coverUrl: pick(existing.coverUrl, detail.coverUrl) ?? existing.coverUrl,
    description: pick(existing.description, detail.description) ?? existing.description,
    releaseGroup: pick(existing.releaseGroup, detail.releaseGroup) ?? existing.releaseGroup,
    platform: pick(existing.platform, detail.platform) ?? existing.platform,
    provenance: pick(existing.provenance, detail.provenance) ?? existing.provenance,
    region: pick(existing.region, detail.region) ?? existing.region,
    fileList: detail.fileList && detail.fileList.length > 0 ? detail.fileList : existing.fileList,
    checksums: detail.checksums && detail.checksums.length > 0 ? detail.checksums : existing.checksums,
    seeds: detail.seeds ?? existing.seeds,
    peers: detail.peers ?? existing.peers,
    verified: detail.verified ?? existing.verified,
    recommended: detail.recommended ?? existing.recommended,
    pluginResultId: existing.pluginResultId ?? detail.pluginResultId ?? null,
    matchScore: Math.max(existing.matchScore ?? 0, detail.matchScore ?? 0),
  };
}

function pushAction(
  actions: ReleaseAction[],
  seen: Set<string>,
  action: ReleaseAction,
): void {
  if (!action.uri || seen.has(action.uri)) return;
  seen.add(action.uri);
  actions.push(action);
}

/**
 * Every way this release can be downloaded, in preference order.
 *
 * A plugin-provided `browserUrl` is an explicit statement that the site needs
 * a real browser session, so it leads; magnets, torrent files and direct
 * mirrors follow. Browser-gated direct URLs are classified as browser actions
 * instead of being handed to the HTTP engine.
 */
export function releaseActions(
  match: Pick<
    DisplayMatch,
    "browserUrl" | "uris" | "magnet" | "torrentUrl" | "title" | "detailUrl" | "sourceName"
  > | null | undefined,
): ReleaseAction[] {
  if (!match) return [];
  const actions: ReleaseAction[] = [];
  const seen = new Set<string>();

  if (match.browserUrl?.trim()) {
    pushAction(actions, seen, {
      kind: "browser",
      uri: match.browserUrl.trim(),
      label: hostLabelForUri(match.browserUrl.trim()),
      hostName: hostLabelForUri(match.browserUrl.trim()),
      needsBrowser: true,
    });
  }

  for (const mirror of extractMirrors(match)) {
    const uri = mirror.uri?.trim();
    if (!uri) continue;
    if (mirror.isMagnet) {
      pushAction(actions, seen, {
        kind: "magnet",
        uri,
        label: mirror.label,
        hostName: "Magnet",
        needsBrowser: false,
      });
      continue;
    }
    if (mirror.isTorrentFile) {
      pushAction(actions, seen, {
        kind: "torrent",
        uri,
        label: mirror.label,
        hostName: "Torrent file",
        needsBrowser: false,
      });
      continue;
    }
    const { isDirect } = classifyUri(uri, match.torrentUrl ?? null);
    if (isDirect) {
      const needsBrowser = mirror.needsBrowser || browserOnlyHoster(uri);
      pushAction(actions, seen, {
        kind: needsBrowser ? "browser" : "direct",
        uri,
        label: mirror.label,
        hostName: mirror.hostName,
        needsBrowser,
      });
    }
  }

  if (actions.length === 0 && match.detailUrl?.trim()) {
    pushAction(actions, seen, {
      kind: "web",
      uri: match.detailUrl.trim(),
      label: hostLabelForUri(match.detailUrl.trim()),
      hostName: hostLabelForUri(match.detailUrl.trim()),
      needsBrowser: false,
    });
  }

  return actions;
}

export function actionKindLabelKey(kind: ReleaseActionKind): string {
  switch (kind) {
    case "browser":
      return "downloadModal.wizardActionBrowser";
    case "magnet":
      return "downloadModal.typeMagnet";
    case "torrent":
      return "downloadModal.typeTorrent";
    case "direct":
      return "downloadModal.typeDirect";
    case "web":
      return "downloadModal.typeWeb";
  }
}


