/** Shared serializers behind every data export format. */

export interface ExportColumn {
  key: string;
  label: string;
}

export type ExportRow = Record<string, unknown>;

export interface ExportTable {
  columns: ExportColumn[];
  rows: ExportRow[];
}

export function exportCellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function quoteCsv(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * CSV with every field quoted, UTF-8 text and CRLF line endings. Quoting
 * everything is the least surprising choice across Excel/Sheets/Numbers.
 */
export function toCsv(table: ExportTable): string {
  const header = table.columns.map((column) => quoteCsv(column.label)).join(",");
  const lines = table.rows.map((row) =>
    table.columns
      .map((column) => quoteCsv(exportCellText(row[column.key])))
      .join(","),
  );
  return `${[header, ...lines].join("\r\n")}\r\n`;
}

export function escapeMarkdownCell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
}

export function toMarkdownTable(table: ExportTable): string {
  const header = `| ${table.columns
    .map((column) => escapeMarkdownCell(column.label))
    .join(" | ")} |`;
  const divider = `| ${table.columns.map(() => "---").join(" | ")} |`;
  const rows = table.rows.map(
    (row) =>
      `| ${table.columns
        .map((column) => escapeMarkdownCell(exportCellText(row[column.key])))
        .join(" | ")} |`,
  );
  return [header, divider, ...rows].join("\n");
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeXmlAttribute(value: string): string {
  return escapeHtml(value).replace(/\r?\n/g, " ");
}

/**
 * Self-contained HTML table page. Deliberately minimal: the rich, themed
 * page is still the library export's own HTML builder; this covers every
 * other surface with one consistent document.
 */
export function toHtmlTable(table: ExportTable, title: string): string {
  const head = table.columns
    .map((column) => `<th>${escapeHtml(column.label)}</th>`)
    .join("");
  const body = table.rows
    .map(
      (row) =>
        `<tr>${table.columns
          .map(
            (column) =>
              `<td>${escapeHtml(exportCellText(row[column.key]))}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 32px; background: #0b0d12; color: #e8eaf0; font: 14px/1.55 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
h1 { margin: 0 0 4px; font-size: 22px; }
p.meta { margin: 0 0 24px; color: #98a0b3; font-size: 12px; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 8px 12px; text-align: left; border-bottom: 1px solid #232838; vertical-align: top; }
th { position: sticky; top: 0; background: #12151d; color: #b8c0d4; font-size: 11px; text-transform: uppercase; letter-spacing: .05em; }
tr:nth-child(even) td { background: #0e1118; }
td { color: #d7dbe6; }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p class="meta">${escapeHtml(new Date().toISOString())}</p>
<table>
<thead><tr>${head}</tr></thead>
<tbody>
${body}
</tbody>
</table>
</body>
</html>
`;
}

export function toPlainText(table: ExportTable): string {
  const headers = table.columns.map((column) => column.label);
  const rows = table.rows.map((row) =>
    table.columns.map((column) => exportCellText(row[column.key])),
  );
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...rows.map((row) => (row[index] ?? "").length),
      0,
    ),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? cell.length))
      .join("  ")
      .replace(/\s+$/, "");
  return [line(headers), ...rows.map(line)].join("\n");
}

export function toPrettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
