import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import SyncResultBanner from "./SyncResultBanner";
import type { StoredStoreSyncStatus } from "../../types/storeSync";

// The banner only needs a translator; a real LanguageProvider would hit the
// backend and load a locale chunk for no benefit here.
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    language: "en",
    t: (key: string, vars?: Record<string, unknown>) => {
      const strings: Record<string, string> = {
        "settings.sync.failed": "Sync failed",
        "storeSync.cancelled": "Sync cancelled",
        "storeSync.warnings": "{count} warning{plural}",
        "storeSync.warningsTitle": "Warnings",
      };
      return (strings[key] ?? key)
        .replace("{count}", String(vars?.count ?? ""))
        .replace("{plural}", String(vars?.plural ?? ""));
    },
  }),
}));

const successStatus: StoredStoreSyncStatus = {
  lastSync: 100,
  success: true,
  warnings: ["profile is private", "one page failed"],
};

function banner(status: StoredStoreSyncStatus, summary?: string) {
  return render(<SyncResultBanner status={status} summary={summary} />);
}

describe("SyncResultBanner", () => {
  it("shows the per-store summary and hides warnings behind a disclosure", () => {
    const { container } = banner(successStatus, "Steam sync complete");

    expect(screen.getByText("Steam sync complete")).toBeInTheDocument();
    expect(screen.getByText(/2 warnings/)).toBeInTheDocument();
    expect(container.querySelector(".sync-result.success")).not.toBeNull();

    const details = container.querySelector("details.sync-result-details");
    expect(details).not.toBeNull();
    expect(details?.querySelectorAll("li")).toHaveLength(2);
  });

  it("renders a hard failure with its error and no disclosure", () => {
    const { container } = banner({
      lastSync: 100,
      success: false,
      warnings: [],
      error: "rate limited",
    });

    expect(screen.getByText("rate limited")).toBeInTheDocument();
    expect(container.querySelector(".sync-result.error")).not.toBeNull();
    expect(container.querySelector("details")).toBeNull();
  });

  it("falls back to the generic failure text", () => {
    banner({ lastSync: 100, success: false, warnings: [] });
    expect(screen.getByText("Sync failed")).toBeInTheDocument();
  });

  it("marks a cancelled run separately from a failure", () => {
    const { container } = banner({
      lastSync: 100,
      success: false,
      cancelled: true,
      warnings: ["3 games imported before cancel"],
    });

    expect(screen.getByText("Sync cancelled")).toBeInTheDocument();
    expect(container.querySelector(".sync-result.cancelled")).not.toBeNull();
    expect(screen.getByText(/1 warning/)).toBeInTheDocument();
  });
});
