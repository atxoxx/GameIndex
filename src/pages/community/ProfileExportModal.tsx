import type { ExportFormatId } from "../../export/types";
import {
  toCsv,
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../export/serialize";
import { ExportModal } from "../../components/ui/ExportModal";
import { useLanguage } from "../../context/LanguageContext";
import { defaultExportBase } from "../../export/types";
import type { ProfileTotals } from "./useProfileController";
import type {
  GamerLevelInfo,
  GamerPersona,
  StreakInfo,
  TimeframePreset,
} from "./statsTypes";

interface ProfileExportModalProps {
  open: boolean;
  onClose: () => void;
  levelInfo: GamerLevelInfo;
  persona: GamerPersona;
  streak: StreakInfo;
  totals: ProfileTotals;
  genreBreakdown: { genre: string; minutes: number }[];
  range: TimeframePreset;
}

const COLUMNS: ExportColumn[] = [
  { key: "group", label: "Group" },
  { key: "metric", label: "Metric" },
  { key: "value", label: "Value" },
];

export function ProfileExportModal({
  open,
  onClose,
  levelInfo,
  persona,
  streak,
  totals,
  genreBreakdown,
  range,
}: ProfileExportModalProps) {
  const { t } = useLanguage();

  const report = {
    exportedAt: new Date().toISOString(),
    range,
    persona: {
      id: persona.id,
      level: levelInfo.level,
      title: levelInfo.title,
      totalXp: levelInfo.totalXp,
    },
    summary: {
      playtimeMinutes: totals.playtimeMin,
      sessions: totals.sessionCount,
      gamesInLibrary: totals.libraryCount,
      gamesPlayed: totals.playedGames,
      achievementsUnlocked: totals.achievementUnlocked,
      achievementsTotal: totals.achievementTotal,
      currentStreak: streak.current,
      longestStreak: streak.longest,
    },
    genres: genreBreakdown,
  };

  const rows: ExportRow[] = [
    { group: "Persona", metric: "Level", value: levelInfo.level },
    { group: "Persona", metric: "Title", value: levelInfo.title },
    { group: "Persona", metric: "Total XP", value: levelInfo.totalXp },
    { group: "Summary", metric: "Playtime (min)", value: totals.playtimeMin },
    { group: "Summary", metric: "Sessions", value: totals.sessionCount },
    { group: "Summary", metric: "Games in library", value: totals.libraryCount },
    { group: "Summary", metric: "Games played", value: totals.playedGames },
    {
      group: "Summary",
      metric: "Achievements unlocked",
      value: totals.achievementUnlocked,
    },
    { group: "Summary", metric: "Achievements total", value: totals.achievementTotal },
    { group: "Streak", metric: "Current days", value: streak.current },
    { group: "Streak", metric: "Longest days", value: streak.longest },
    ...genreBreakdown.map((entry) => ({
      group: "Genres",
      metric: entry.genre,
      value: entry.minutes,
    })),
  ];

  const build = (format: ExportFormatId): string => {
    if (format === "json") return toPrettyJson(report);
    const table = { columns: COLUMNS, rows };
    if (format === "csv") return toCsv(table);
    if (format === "markdown") return toMarkdownTable(table);
    if (format === "html") return toHtmlTable(table, t("stats.exportData"));
    return toPlainText(table);
  };

  return (
    <ExportModal
      open={open}
      onClose={onClose}
      title={t("stats.exportData")}
      defaultFormat="json"
      filenameBase={defaultExportBase("profile")}
      onBuild={build}
    />
  );
}

export default ProfileExportModal;
