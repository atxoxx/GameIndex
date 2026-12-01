/** Shared export formats used by every export surface. */
export type ExportFormatId =
  | "json"
  | "csv"
  | "markdown"
  | "html"
  | "text"
  | "opml";

export interface ExportFormatSpec {
  id: ExportFormatId;
  /** i18n key for the picker label. */
  labelKey: string;
  extension: string;
  mime: string;
}

export const EXPORT_FORMATS: Record<ExportFormatId, ExportFormatSpec> = {
  json: {
    id: "json",
    labelKey: "export.format.json",
    extension: "json",
    mime: "application/json",
  },
  csv: {
    id: "csv",
    labelKey: "export.format.csv",
    extension: "csv",
    mime: "text/csv",
  },
  markdown: {
    id: "markdown",
    labelKey: "export.format.markdown",
    extension: "md",
    mime: "text/markdown",
  },
  html: {
    id: "html",
    labelKey: "export.format.html",
    extension: "html",
    mime: "text/html",
  },
  text: {
    id: "text",
    labelKey: "export.format.text",
    extension: "txt",
    mime: "text/plain",
  },
  opml: {
    id: "opml",
    labelKey: "export.format.opml",
    extension: "opml",
    mime: "text/x-opml",
  },
};

export const COMMON_EXPORT_FORMATS: ExportFormatId[] = [
  "json",
  "csv",
  "markdown",
  "html",
  "text",
];

const KNOWN_EXTENSIONS = Object.values(EXPORT_FORMATS).map(
  (format) => `.${format.extension}`,
);

/** Date suffix shared by every default export name. */
export function exportDateStamp(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** `gameindex_<area>_<YYYY-MM-DD>` with the area reduced to file-safe text. */
export function defaultExportBase(area: string): string {
  const slug = area
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `gameindex_${slug || "export"}_${exportDateStamp()}`;
}

/** Strip directories, known extensions and characters Windows rejects. */
export function sanitizeExportBase(value: string): string {
  let name = value.trim();
  for (const extension of KNOWN_EXTENSIONS) {
    if (name.toLowerCase().endsWith(extension)) {
      name = name.slice(0, -extension.length);
      break;
    }
  }
  name = name
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return name || "gameindex_export";
}

export function exportWithExtension(
  base: string,
  format: ExportFormatId,
): string {
  return `${sanitizeExportBase(base)}.${EXPORT_FORMATS[format].extension}`;
}
