import { useMemo } from "react";
import type { Game, GameSession } from "../../types/game";
import { gameDisplayName } from "../../types/game";
import { useLanguage } from "../../context/LanguageContext";
import { ExportModal } from "../ui/ExportModal";
import { defaultExportBase, type ExportFormatId } from "../../export/types";
import {
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";
import type { ActivityRange } from "../../utils/activity/range";
import { formatDateTime } from "../../utils/localeFormat";
import {
  buildActivityCsv,
  buildActivityExportPayload,
  type ActivityNoteLike,
} from "../../utils/activity/export";

interface ActivityExportModalProps {
  open: boolean;
  onClose: () => void;
  sessions: GameSession[];
  games: Game[];
  notes: Record<string, ActivityNoteLike | undefined>;
  range: ActivityRange;
  /** File-name area, e.g. "activity" or "activity-<game>". */
  fileBase: string;
}

export function ActivityExportModal({
  open,
  onClose,
  sessions,
  games,
  notes,
  range,
  fileBase,
}: ActivityExportModalProps) {
  const { t, language } = useLanguage();

  const columns = useMemo<ExportColumn[]>(
    () => [
      { key: "game", label: "Game" },
      { key: "date", label: "Played at" },
      { key: "duration", label: "Duration (min)" },
      { key: "platform", label: "Platform" },
      { key: "avgFps", label: "Avg FPS" },
      { key: "minFps", label: "Min FPS" },
      { key: "maxFps", label: "Max FPS" },
      { key: "cpu", label: "Avg CPU %" },
      { key: "gpu", label: "Avg GPU %" },
      { key: "ram", label: "Avg RAM %" },
      { key: "cpuTemp", label: "Avg CPU temp" },
      { key: "gpuTemp", label: "Avg GPU temp" },
      { key: "notes", label: "Notes" },
    ],
    [],
  );

  const rows = useMemo<ExportRow[]>(() => {
    const gameById = new Map(games.map((game) => [game.id, game]));
    return sessions.map((session) => {
      const game = gameById.get(session.gameId);
      return {
        game: game ? gameDisplayName(game) : session.gameName,
        date: formatDateTime(session.date, language),
        duration: session.durationMin,
        platform: game?.platform ?? "Local",
        avgFps: session.metrics?.avgFps ?? "",
        minFps: session.metrics?.minFps ?? "",
        maxFps: session.metrics?.maxFps ?? "",
        cpu: session.metrics?.avgCpuUsage ?? "",
        gpu: session.metrics?.avgGpuUsage ?? "",
        ram: session.metrics?.avgRamUsage ?? "",
        cpuTemp: session.metrics?.avgCpuTemp ?? "",
        gpuTemp: session.metrics?.avgGpuTemp ?? "",
        notes: notes[session.id]?.note ?? "",
      };
    });
  }, [sessions, games, notes]);

  const build = (format: ExportFormatId): string => {
    if (format === "json") {
      return toPrettyJson(
        buildActivityExportPayload(sessions, games, notes, range),
      );
    }
    if (format === "csv") return buildActivityCsv(sessions, games, notes, language);
    if (format === "markdown") return toMarkdownTable({ columns, rows });
    if (format === "html")
      return toHtmlTable(
        { columns, rows },
        t("activityWs.export.menu"),
      );
    return toPlainText({ columns, rows });
  };

  return (
    <ExportModal
      open={open}
      onClose={onClose}
      title={t("activity.exportBtn")}
      defaultFormat="json"
      filenameBase={defaultExportBase(fileBase)}
      count={sessions.length}
      disabled={sessions.length === 0}
      onBuild={build}
    />
  );
}

export default ActivityExportModal;
