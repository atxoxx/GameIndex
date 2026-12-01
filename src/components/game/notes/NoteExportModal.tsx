import type { GameNote } from "../../../types/gameNote";
import { useLanguage } from "../../../context/LanguageContext";
import { ExportModal } from "../../ui/ExportModal";
import { formatDateTime } from "../../../utils/localeFormat";
import type { ExportFormatId } from "../../../export/types";
import {
  escapeHtml,
  toCsv,
  toPlainText,
  toPrettyJson,
  type ExportColumn,
  type ExportRow,
} from "../../../export/serialize";

interface NoteExportModalProps {
  open: boolean;
  onClose: () => void;
  note: GameNote;
  gameName: string;
  title: string;
  content: string;
  tags: string[];
  /** File name without extension, already reduced to file-safe text. */
  filenameBase: string;
}

/**
 * Single-note export on the shared dialog: Markdown stays the default, and
 * the same note can leave as text, HTML, JSON or CSV.
 */
export function NoteExportModal({
  open,
  onClose,
  note,
  gameName,
  title,
  content,
  tags,
  filenameBase,
}: NoteExportModalProps) {
  const { t, language } = useLanguage();
  const heading = title.trim() || t("notes.untitled");
  const columns: ExportColumn[] = [
    { key: "title", label: "Title" },
    { key: "game", label: "Game" },
    { key: "tags", label: "Tags" },
    { key: "content", label: "Content" },
    { key: "updated", label: "Updated" },
  ];
  const row: ExportRow = {
    title: heading,
    game: gameName,
    tags: tags.join(", "),
    content,
    updated: formatDateTime(note.updatedAt, language),
  };

  const build = (format: ExportFormatId): string => {
    if (format === "json") {
      return toPrettyJson({
        exportedAt: new Date().toISOString(),
        game: gameName,
        title: heading,
        content,
        tags,
        pinned: note.pinned,
        createdAt: new Date(note.createdAt).toISOString(),
        updatedAt: new Date(note.updatedAt).toISOString(),
      });
    }
    if (format === "csv") return toCsv({ columns, rows: [row] });
    if (format === "html") {
      return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(heading)}</title>
</head>
<body>
<h1>${escapeHtml(heading)}</h1>
<p>${escapeHtml(gameName)} · ${escapeHtml(formatDateTime(note.updatedAt, language))}</p>
<pre>${escapeHtml(content)}</pre>
</body>
</html>
`;
    }
    if (format === "text") return toPlainText({ columns, rows: [row] });
    return `# ${heading}\n\n${content}`;
  };

  return (
    <ExportModal
      open={open}
      onClose={onClose}
      title={t("notes.export")}
      formats={["markdown", "html", "json", "text", "csv"]}
      defaultFormat="markdown"
      filenameBase={filenameBase}
      onBuild={build}
    />
  );
}

export default NoteExportModal;
