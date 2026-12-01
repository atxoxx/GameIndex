import { describe, expect, it } from "vitest";
import {
  EXPORT_FORMATS,
  defaultExportBase,
  exportDateStamp,
  exportWithExtension,
  sanitizeExportBase,
} from "./types";

describe("export format types", () => {
  it("keeps a file extension and MIME type per format", () => {
    expect(EXPORT_FORMATS.markdown.extension).toBe("md");
    expect(EXPORT_FORMATS.text.extension).toBe("txt");
    expect(EXPORT_FORMATS.opml.mime).toBe("text/x-opml");
  });

  it("stamps dates as YYYY-MM-DD in local time", () => {
    expect(exportDateStamp(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("builds gameindex_<area>_<date> default names", () => {
    const base = defaultExportBase("Download Stats");
    expect(base).toMatch(/^gameindex_download-stats_\d{4}-\d{2}-\d{2}$/);
  });

  it("strips directories, extensions and characters Windows rejects", () => {
    expect(sanitizeExportBase("C:/exports/my:report?.csv")).toBe("C__exports_my_report_");
    expect(sanitizeExportBase("report.md")).toBe("report");
    expect(sanitizeExportBase("   ")).toBe("gameindex_export");
  });

  it("appends the extension for the chosen format", () => {
    expect(exportWithExtension("gameindex_library_2026-01-05", "csv")).toBe(
      "gameindex_library_2026-01-05.csv",
    );
  });
});
