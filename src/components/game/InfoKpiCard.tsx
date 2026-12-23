import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import { Button, KpiTile } from "../ui";
import {
  PLAY_STATUS_DETAILS,
  formatCost,
  formatSize,
  gameDisplayName,
  type Game,
  type PlayStatus,
  type SizeUnit,
} from "../../types/game";
import { usePrice } from "../../context/PriceContext";
import { useEmulatorName } from "./useEmulatorName";
import {
  IconBuilding,
  IconCalendar,
  IconCheck,
  IconDownload,
  IconExternalLink,
  IconFolder,
  IconHardDrive,
  IconInfo,
  IconPencil,
  IconPlatform,
  IconRefresh,
  IconStar,
  IconTag,
  IconUser,
  IconUsers,
  IconClock,
  IconX,
  IconCopy,
} from "./icons";
import {
  useGameUpdateCheck,
  type DetectedVersionConfidence,
  type DetectedVersionKind,
} from "../../hooks/useGameUpdateCheck";
import GameStatusDropdown from "./GameStatusDropdown";
import { useToast } from "../../context/ToastContext";
import { useLanguage } from "../../context/LanguageContext";
import { formatDate, formatTime } from "../../utils/localeFormat";
import { useGameActions } from "../../context/GameContext";

/**
 * InfoKpiCard
 *
 *  Right-sidebar "Info" card. Hybrid layout surfacing the
 *  highest-value metadata as a row of KPI tiles, with the
 *  remaining fields in a scannable definition list.
 */

interface InfoKpiCardProps {
  game: Game;
  sizeUnit: SizeUnit;
  onEditSize?: () => void;
  /** Hide the play-status KPI tile (used on store pages where "Backlog" is meaningless). */
  hideStatus?: boolean;
}

interface DetailRow {
  label: string;
  value: ReactNode;
  icon: ReactNode;
  /** Marks rows duplicated by the ≤1100px compact essentials strip. */
  className?: string;
}

/**
 * Shared version display: the installed version (game record first, then
 * the exe file-version probe) and the pending update, when the download
 * sources carry a newer build. Used by the Info rows, the QuickStats
 * version tile and the compact essentials strip so the three never
 * disagree about what "the version" is.
 */
export interface GameVersionDisplay {
  displayVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  /** Detection source of the installed version (e.g. "steam_manifest"), when known. */
  source?: string | null;
  kind?: DetectedVersionKind;
  confidence?: DetectedVersionConfidence;
  /** Epoch ms when the latest version was last checked, when known. */
  checkedAt?: number | null;
}

export function resolveGameVersionDisplay(
  game: Game,
  installedVersion: string | null,
  latestVersion: string | null,
  updateStatus: string,
  extra?: {
    source?: string | null;
    kind?: DetectedVersionKind;
    confidence?: DetectedVersionConfidence;
    checkedAt?: number | null;
  },
): GameVersionDisplay {
  return {
    displayVersion: game.version?.trim() || installedVersion,
    latestVersion,
    updateAvailable: updateStatus === "update-available" && !!latestVersion,
    source: extra?.source ?? null,
    kind: extra?.kind,
    confidence: extra?.confidence,
    checkedAt: extra?.checkedAt ?? null,
  };
}

const VERSION_SOURCE_LABELS: Record<string, string> = {
  manual: "Manual",
  exe: "Exe file",
  steam_manifest: "Steam manifest",
  gog_manifest: "GOG manifest",
  epic_manifest: "Epic manifest",
  xbox_manifest: "Xbox manifest",
  itch_receipt: "itch.io receipt",
  folder_manifest: "Folder manifest",
  asar_package: "App package",
  plist: "Plist",
  elf_buildid: "ELF build ID",
};

/** Human label for a detection source id ("steam_manifest" → "Steam manifest"). */
export function formatVersionSourceLabel(source: string | null | undefined): string | null {
  if (!source) return null;
  const known = VERSION_SOURCE_LABELS[source];
  if (known) return known;
  const cleaned = source.replace(/[_-]+/g, " ").trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : null;
}

/**
 * "via Steam manifest · Last checked: 03:05" detail shown next to the
 * installed version. Plain source names are used (no dedicated i18n key);
 * the checked-at half reuses the existing `updater.lastChecked` pattern
 * when a translator is supplied.
 */
export function formatVersionDetectionDetail(args: {
  source?: string | null;
  checkedAt?: number | null;
  language?: string;
  t?: (key: string, vars?: Record<string, unknown>) => string;
}): string | null {
  const bits: string[] = [];
  const label = formatVersionSourceLabel(args.source);
  if (label) bits.push(`via ${label}`);
  if (args.checkedAt) {
    const time = formatTime(new Date(args.checkedAt), args.language);
    if (time) bits.push(args.t ? args.t("updater.lastChecked", { time }) : `checked ${time}`);
  }
  return bits.length > 0 ? bits.join(" · ") : null;
}

/** Split a path into its folder and file-name parts for ROM display. */
export function splitPath(path: string): { folder: string; file: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const lastSep = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (lastSep < 0) return { folder: "", file: trimmed };
  return { folder: trimmed.slice(0, lastSep + 1), file: trimmed.slice(lastSep + 1) };
}

function getParentDir(filePath: string): string | null {
  if (!filePath) return null;
  const trimmed = filePath.replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const lastSep = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (lastSep < 0) return null;
  if (lastSep === 0) return null;
  const parent = trimmed.slice(0, lastSep);
  if (!parent) return null;
  // A file at a drive root ("C:\game.exe") still has an openable folder.
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}\\`;
  return parent;
}

const EXE_PATH_DISPLAY_MAX = 56;
function shortExePath(filePath: string): string {
  if (filePath.length <= EXE_PATH_DISPLAY_MAX) return filePath;
  const TAIL_LEN = EXE_PATH_DISPLAY_MAX - 2;
  return "…" + filePath.slice(-TAIL_LEN);
}

function InfoKpiCard({
  game,
  sizeUnit,
  onEditSize,
  hideStatus,
}: InfoKpiCardProps) {
  const { showToast } = useToast();
  const { t, language } = useLanguage();
  const { updateGame } = useGameActions();

  // Installed-version detection + download-source update check. The hero
  // DownloadButton runs the same hook for this game; the module-level
  // in-flight dedupe keeps it to one source search per page visit.
  const update = useGameUpdateCheck(game, { auto: false });
  const {
    status: updateStatus,
    installedVersion,
    latestVersion,
    refresh,
    source: versionSource,
    kind: versionKind,
    confidence: versionConfidence,
    checkedAt: versionCheckedAt,
  } = update;
  // A manual re-check makes sense when a version, exe, install root or Steam AppID is available.
  const canCheckForUpdates =
    game.installed && !!(game.version || game.path || game.detectedExe || game.sizeRootPath || game.steamAppId);

  // Store price provider: the Value card's CheapShark lookup (via
  // PriceContext) is the ONE provider for both the Info price tile and
  // the Value card's "store now" line. (GameValueCard is outside this
  // change's file scope, so its provider wins; switching it to Steam
  // would mean editing it.) While the lookup is in flight `usePrice`
  // returns null, which reads as "No price" below — never "Loading".
  const gamePrice = usePrice(gameDisplayName(game) || game.name);
  const storePrice = gamePrice?.salePrice ?? gamePrice?.normalPrice ?? null;
  const hasPrice = storePrice != null && storePrice > 0;

  const emulatorName = useEmulatorName(game.emulatorId);

  const [measuring, setMeasuring] = useState(false);
  const handleMeasureSize = useCallback(async () => {
    if (measuring) return;
    setMeasuring(true);
    try {
      // Same command Storage's bulk recalculate uses (`detect_game_size`),
      // then persist through the normal game update like Storage does.
      const result = await invoke<{ sizeBytes: number; rootPath: string }>(
        "detect_game_size",
        {
          exePath: game.path,
          gameName: game.name,
          rootOverride: null,
          steamAppId: game.steamAppId ?? null,
        },
      );
      updateGame(game.id, {
        sizeBytes: result.sizeBytes,
        sizeRootPath: result.rootPath,
        sizeDetectedAt: new Date().toISOString(),
      });
      showToast("Size measured", "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : String(err),
        "error",
      );
    } finally {
      setMeasuring(false);
    }
  }, [game.id, game.name, game.path, game.steamAppId, measuring, showToast, updateGame]);

  const exePath = game.path?.trim() ?? "";
  const parentDir = exePath ? getParentDir(exePath) : null;
  const showExecutable = Boolean(parentDir);
  const displayPath = shortExePath(exePath);

  const handleOpenInExplorer = useCallback(async () => {
    if (!parentDir) return;
    try {
      await openPath(parentDir);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      showToast(`Could not open folder: ${message}`, "error");
    }
  }, [parentDir, showToast]);

  const handleCopyPath = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!exePath) return;
      try {
        await navigator.clipboard.writeText(exePath);
        showToast(t("common.copiedToClipboard", { label: t("info.executable") }), "success");
      } catch {
        showToast(t("common.copyFailed"), "error");
      }
    },
    [exePath, showToast, t]
  );

  const handleCopyAppId = useCallback(
    async (appId: string | number) => {
      try {
        await navigator.clipboard.writeText(String(appId));
        showToast(t("common.copiedToClipboard", { label: "AppID" }), "success");
      } catch {
        showToast(t("common.copyFailed"), "error");
      }
    },
    [showToast, t]
  );

  const handleStatusChange = useCallback(
    (status: PlayStatus) => updateGame(game.id, { playStatus: status }),
    [game.id, updateGame]
  );

  const kpis = useMemo(() => {
    const items: ReactNode[] = [];

    if (!hideStatus) {
      items.push(
        <KpiTile
          key="play-status"
          size="sm"
          className="info-essential-tile"
          label={t("hero.status")}
          icon={<IconStar size={12} />}
          value={<GameStatusDropdown game={game} onChange={handleStatusChange} />}
          intent={
            game.playStatus === "playing"
              ? "success"
              : game.playStatus === "completed"
                ? "info"
                : game.playStatus === "on_hold"
                  ? "warning"
                  : game.playStatus === "abandoned"
                    ? "danger"
                    : "default"
          }
        />
      );
    }

    items.push(
      <KpiTile
        key="play-time"
        size="sm"
        label={t("hero.playTime")}
        icon={<IconClock size={12} />}
        value={game.playTime}
        subtext={game.installed ? t("filter.installed") : t("game.notInstalled")}
        intent={game.installed ? "success" : "default"}
      />
    );

    if (game.sizeBytes != null) {
      items.push(
        <KpiTile
          key="size"
          size="sm"
          label={t("info.size")}
          icon={<IconHardDrive size={12} />}
          value={formatSize(game.sizeBytes, sizeUnit)}
          trailing={<IconPencil size={12} className="kpi-tile__pencil" />}
          {...(onEditSize
            ? {
                onClick: onEditSize,
                role: "button",
                tabIndex: 0,
                title: t("info.editSize"),
              }
            : {})}
          className="kpi-tile--clickable info-essential-tile"
        />
      );
    } else {
      // Never measured: say so honestly instead of omitting the tile
      // (the Measure button below runs Storage's detection command).
      items.push(
        <KpiTile
          key="size"
          size="sm"
          label={t("info.size")}
          icon={<IconHardDrive size={12} />}
          value="Not measured"
          subtext="—"
          className="info-essential-tile"
        />
      );
    }

    items.push(
      <KpiTile
        key="price"
        size="sm"
        label={t("info.price")}
        icon={<IconTag size={12} />}
        value={hasPrice ? formatCost(storePrice!, "USD") : "—"}
        subtext={
          hasPrice
            ? gamePrice && gamePrice.discountPercent > 0
              ? `-${gamePrice.discountPercent}%`
              : "Store now"
            : "No price"
        }
        intent={hasPrice && gamePrice?.isOnSale ? "success" : "default"}
      />
    );

    return items;
  }, [
    game,
    sizeUnit,
    onEditSize,
    hasPrice,
    storePrice,
    gamePrice,
    hideStatus,
    handleStatusChange,
    t,
    language,
  ]);

  const rows = useMemo<DetailRow[]>(() => {
    const addedDate = formatDate(new Date(game.addedAt), language, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
    const out: DetailRow[] = [
      { label: t("info.platform"), value: game.platform, icon: <IconPlatform size={12} /> },
      { label: t("hero.added"), value: addedDate, icon: <IconCalendar size={12} /> },
    ];

    // Installed exe version (read from the file-version resource or explicit game record) and,
    // when the download sources carry a newer build, the newest version
    // found there. Both render immediately when available.
    const { displayVersion, latestVersion: latest, updateAvailable, source, checkedAt } =
      resolveGameVersionDisplay(game, installedVersion, latestVersion, updateStatus, {
        source: versionSource,
        kind: versionKind,
        confidence: versionConfidence,
        checkedAt: versionCheckedAt,
      });
    const versionDetail = formatVersionDetectionDetail({ source, checkedAt, language, t });
    if (displayVersion) {
      out.push({
        label: t("info.version"),
        className: "info-essential-row",
        value: (
          <>
            <span
              className="info-dl-value-tag info-dl-value-tag--default"
              onClick={onEditSize}
              style={onEditSize ? { cursor: "pointer" } : undefined}
              title={onEditSize ? t("edit.label.version") : undefined}
            >
              {displayVersion}
            </span>
            {versionDetail && (
              <span
                className="info-version-detection-detail"
                style={{ marginInlineStart: "0.5em", opacity: 0.75, fontSize: "0.85em" }}
              >
                {versionDetail}
              </span>
            )}
          </>
        ),
        icon: <IconTag size={12} />,
      });
    }
    if (updateAvailable && latest) {
      out.push({
        label: t("info.latestVersion"),
        className: "info-essential-row",
        value: (
          <span className="info-dl-value-tag info-dl-value-tag--warning">{latest}</span>
        ),
        icon: <IconDownload size={12} />,
      });
    }

    if (game.modsSizeBytes != null && game.modsSizeBytes > 0) {
      out.push({
        label: "Mods",
        value: (
          <span title={game.modsFolder ?? undefined}>
            {formatSize(game.modsSizeBytes, sizeUnit)}
          </span>
        ),
        icon: <IconHardDrive size={12} />,
      });
    }

    // Emulator / ROM identity for scanned-ROM games: owning emulator,
    // ROM folder + file (copyable), and the parsed ROM tags/profile.
    if (game.emulatorId) {
      if (emulatorName) {
        out.push({
          label: "Emulator",
          value: emulatorName,
          icon: <IconPlatform size={12} />,
        });
      }
      const romPath = game.romPath?.trim() || game.path?.trim() || "";
      if (romPath) {
        const { folder, file } = splitPath(romPath);
        out.push({
          label: "ROM",
          value: (
            <span className="info-rom-path">
              <span className="info-rom-path__folder" title={romPath}>
                {folder}
              </span>
              <span className="info-rom-path__file">{file}</span>
              <button
                type="button"
                className="info-rom-path__copy"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(romPath);
                    showToast(t("common.copiedToClipboard", { label: "ROM path" }), "success");
                  } catch {
                    showToast(t("common.copyFailed"), "error");
                  }
                }}
                title={t("gamePage.copyPath")}
                aria-label={t("gamePage.copyPath")}
              >
                <IconCopy size={12} />
              </button>
            </span>
          ),
          icon: <IconFolder size={12} />,
        });
      }
      const romChips: string[] = [];
      if (game.romRegion) romChips.push(game.romRegion);
      if (game.romLanguage) romChips.push(game.romLanguage);
      if (game.romDisc != null) romChips.push(`Disc ${game.romDisc}`);
      const profile = game.romProfile;
      if (profile) {
        const bits = [
          profile.graphicsBackend,
          profile.resolution,
          profile.controllerLayout,
          profile.shaders,
          profile.fullscreen ? "Fullscreen" : undefined,
        ].filter((v): v is string => !!v);
        if (bits.length > 0) romChips.push(bits.join(" · "));
      }
      if (romChips.length > 0) {
        out.push({
          label: "ROM info",
          value: (
            <span className="info-rom-chips">
              {romChips.map((chip) => (
                <span key={chip} className="spec-pill">
                  {chip}
                </span>
              ))}
            </span>
          ),
          icon: <IconInfo size={12} />,
        });
      }
    }

    if (game.steamAppId) {
      out.push({
        label: "Steam AppID",
        value: (
          <span
            className="info-appid-pill"
            onClick={() => handleCopyAppId(game.steamAppId!)}
            title={t("gamePage.copyAppId")}
            role="button"
            tabIndex={0}
          >
            <span>{game.steamAppId}</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ width: 11, height: 11, opacity: 0.7 }}>
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </span>
        ),
        icon: <IconTag size={12} />,
      });
    }

    // Other store ids, same copyable pill pattern as Steam AppID.
    const otherStoreIds: { label: string; value: string }[] = [];
    const epicId = game.epicCatalogItemId || game.epicNamespace;
    if (epicId) otherStoreIds.push({ label: "Epic", value: epicId });
    if (game.gogGameId) otherStoreIds.push({ label: "GOG ID", value: game.gogGameId });
    if (game.humbleGameId) otherStoreIds.push({ label: "Humble", value: game.humbleGameId });
    if (game.rockstarTitleId) otherStoreIds.push({ label: "Rockstar", value: game.rockstarTitleId });
    if (game.uplayGameId) otherStoreIds.push({ label: "Uplay", value: game.uplayGameId });
    for (const storeId of otherStoreIds) {
      out.push({
        label: storeId.label,
        value: (
          <span
            className="info-appid-pill"
            onClick={() => handleCopyAppId(storeId.value)}
            title={t("gamePage.copyAppId")}
            role="button"
            tabIndex={0}
          >
            <span>{storeId.value}</span>
            <IconCopy size={11} />
          </span>
        ),
        icon: <IconTag size={12} />,
      });
    }

    if (game.developer) {
      out.push({
        label: t("info.developer"),
        value: game.developer,
        icon: <IconUser size={12} />,
      });
    }
    if (game.publisher) {
      out.push({
        label: t("info.publisher"),
        value: game.publisher,
        icon: <IconBuilding size={12} />,
      });
    }
    if (game.releaseDate) {
      out.push({
        label: t("info.released"),
        value: game.releaseDate,
        icon: <IconCalendar size={12} />,
      });
    }

    if (game.gameCategory) {
      out.push({
        label: t("info.gameType"),
        value: game.gameCategory,
        icon: <IconInfo size={12} />,
      });
    }
    if (game.releaseStatus) {
      const isFutureRelease =
        !!game.releaseDate &&
        (() => {
          const tm = new Date(game.releaseDate).getTime();
          return Number.isFinite(tm) && tm > Date.now();
        })();
      const effectiveStatus =
        isFutureRelease && game.releaseStatus.toLowerCase().includes("released")
          ? "Upcoming"
          : game.releaseStatus;
      const intent = effectiveStatus.toLowerCase().includes("released")
        ? "success"
        : effectiveStatus.toLowerCase().includes("early")
          ? "warning"
          : effectiveStatus.toLowerCase() === "upcoming"
            ? "info"
            : "default";
      out.push({
        label: t("info.releaseStatus"),
        value: (
          <span className={`info-dl-value-tag info-dl-value-tag--${intent}`}>
            {effectiveStatus}
          </span>
        ),
        icon: <IconCheck size={12} />,
      });
    }
    if (game.alternativeNames && game.alternativeNames.length > 0) {
      out.push({
        label: t("info.aka"),
        value: game.alternativeNames.join(", "),
        icon: <IconUsers size={12} />,
      });
    }
    return out;
  }, [
    game,
    t,
    language,
    sizeUnit,
    showToast,
    emulatorName,
    handleCopyAppId,
    updateStatus,
    installedVersion,
    latestVersion,
    versionSource,
    versionKind,
    versionConfidence,
    versionCheckedAt,
    onEditSize,
  ]);

  return (
    <section className="game-section info-kpi-card">
      <h2 className="game-section-title">
        <span className="game-section-title__icon" aria-hidden>
          <IconInfo size={16} />
        </span>
        {t("info.title")}
        {canCheckForUpdates && (
          <button
            type="button"
            className="info-refresh-btn"
            onClick={refresh}
            disabled={updateStatus === "checking"}
            title={t("info.checkForUpdates")}
            aria-label={t("info.checkForUpdates")}
          >
            <IconRefresh
              size={14}
              className={updateStatus === "checking" ? "info-refresh-btn__icon--spin" : undefined}
            />
          </button>
        )}
      </h2>

      {kpis.length > 0 && <div className="kpi-row">{kpis}</div>}

      {game.sizeBytes == null && (game.path || game.sizeRootPath) && (
        <div className="info-measure-row">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleMeasureSize()}
            isLoading={measuring}
            disabled={measuring}
          >
            Measure size
          </Button>
        </div>
      )}

      <dl className="info-dl">
        {rows.map((row) => (
          <div className={`info-dl-row${row.className ? ` ${row.className}` : ""}`} key={row.label}>
            <dt className="info-dl-label">
              <span className="info-dl-icon" aria-hidden>
                {row.icon}
              </span>
              {row.label}
            </dt>
            <dd className="info-dl-value">{row.value}</dd>
          </div>
        ))}
        {!kpis.length && rows.length === 0 && (
          <div className="info-dl-empty">
            <IconX size={14} />
            {t("info.noMetadata")}
          </div>
        )}
      </dl>

      {showExecutable && (
        <div className="info-exe-path-container info-essential-path">
          <button
            type="button"
            className="info-exe-path"
            onClick={handleOpenInExplorer}
            title={t("info.openFolderTitle", { path: exePath })}
            aria-label={t("info.openFolderTitle", { path: exePath })}
          >
            <span className="info-exe-path__head">
              <span className="info-exe-path__folder" aria-hidden>
                <IconFolder size={12} />
              </span>
              <span className="info-exe-path__label">{t("info.executable")}</span>
            </span>
            <span className="info-exe-path__body">
              <span className="info-exe-path__text">{displayPath}</span>
              <span className="info-exe-path__arrow" aria-hidden>
                <IconExternalLink size={14} />
              </span>
            </span>
          </button>
          <button
            type="button"
            className="info-exe-copy-btn"
            onClick={handleCopyPath}
            title={t("gamePage.copyPath")}
            aria-label={t("gamePage.copyPath")}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
        </div>
      )}

      {game.genres && game.genres.length > 0 && (
        <div className="info-genres">
          {game.genres.map((g) => (
            <span key={g} className="spec-pill">
              {g}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * GameInfoEssentialsStrip — compact summary strip rendered right after
 * QuickStats at ≤1100px (CSS hides it above that breakpoint, where the
 * rail Info card carries the same facts). Built from the same shared
 * version/status/size derivations as InfoKpiCard's rows so the strip and
 * the card never disagree; the duplicated rows in the rail card are
 * hidden at the same breakpoint via `.info-essential-*` classes.
 */
export const GameInfoEssentialsStrip = memo(function GameInfoEssentialsStrip({
  game,
  sizeUnit,
}: {
  game: Game;
  sizeUnit: SizeUnit;
}) {
  const { t, language } = useLanguage();
  const update = useGameUpdateCheck(game, { auto: false });
  const {
    status: updateStatus,
    installedVersion: hookInstalledVersion,
    latestVersion: hookLatestVersion,
    source: hookSource,
    kind: hookKind,
    confidence: hookConfidence,
    checkedAt: hookCheckedAt,
  } = update;

  // Memoized on the strip's true inputs: resolveGameVersionDisplay reads
  // only game.version (plus the hook fields), the rows read playStatus /
  // sizeBytes / path / lastPlayed, and the labels go through t/language.
  // Without this, every GameDetail re-render rebuilt the row labels and
  // re-ran the Intl date/time formatting.
  const items = useMemo<{ label: string; value: ReactNode }[]>(() => {
    const { displayVersion, latestVersion, updateAvailable, source, checkedAt } =
      resolveGameVersionDisplay(game, hookInstalledVersion, hookLatestVersion, updateStatus, {
        source: hookSource,
        kind: hookKind,
        confidence: hookConfidence,
        checkedAt: hookCheckedAt,
      });
    const versionDetail = formatVersionDetectionDetail({ source, checkedAt, language, t });
    const statusDetails = PLAY_STATUS_DETAILS[game.playStatus ?? "backlog"];
    const exePath = game.path?.trim() ?? "";
    const lastPlayedLabel = game.lastPlayed
      ? formatDate(new Date(game.lastPlayed), language, {
          year: "numeric",
          month: "short",
          day: "numeric",
        })
      : null;

    const next: { label: string; value: ReactNode }[] = [
      { label: t("hero.status"), value: t(statusDetails.labelKey) },
      {
        label: t("info.size"),
        value:
          game.sizeBytes != null ? formatSize(game.sizeBytes, sizeUnit) : "Not measured",
      },
    ];
    if (displayVersion) {
      const base =
        updateAvailable && latestVersion ? `${displayVersion} → ${latestVersion}` : displayVersion;
      next.push({
        label: t("info.version"),
        value: versionDetail ? `${base} (${versionDetail})` : base,
      });
    }
    if (exePath) {
      next.push({ label: t("info.executable"), value: shortExePath(exePath) });
    }
    if (lastPlayedLabel) {
      next.push({ label: t("game.quickStats.lastPlayed"), value: lastPlayedLabel });
    }
    return next;
  }, [
    game,
    t,
    language,
    sizeUnit,
    game.playStatus,
    game.sizeBytes,
    game.path,
    game.lastPlayed,
    game.version,
    updateStatus,
    hookInstalledVersion,
    hookLatestVersion,
    hookSource,
    hookKind,
    hookConfidence,
    hookCheckedAt,
  ]);

  return (
    <div className="game-info-essentials" role="group" aria-label={t("info.title")}>
      {items.map((item) => (
        <span className="game-info-essentials__item" key={item.label}>
          <span className="game-info-essentials__label">{item.label}</span>
          <span className="game-info-essentials__value" title={typeof item.value === "string" ? item.value : undefined}>
            {item.value}
          </span>
        </span>
      ))}
    </div>
  );
});

export default memo(InfoKpiCard);
