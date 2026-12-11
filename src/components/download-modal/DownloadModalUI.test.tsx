import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { LanguageProvider } from "../../context/LanguageContext";
import { DownloadToolbar } from "./DownloadToolbar";
import { ResultsPane } from "./ResultsPane";
import { QueuePreview } from "./QueuePreview";
import { DEFAULT_FILTERS } from "./useFilterPresets";
import type { DisplayMatch } from "./types";
import type { TorrentDownload } from "../../types/download";

function match(overrides: Partial<DisplayMatch>): DisplayMatch {
  return {
    sourceName: "Source",
    sourceId: "s",
    title: "Game",
    fileSize: "1 GB",
    uris: [],
    magnet: null,
    uploadDate: null,
    matchScore: 0.9,
    isNew: false,
    provider: "source",
    id: "id",
    ...overrides,
  };
}

function wrap(ui: React.ReactElement) {
  return render(<LanguageProvider>{ui}</LanguageProvider>);
}

describe("ResultsPane", () => {
  const matches = [
    match({ id: "a", title: "Elden Ring [FitGirl Repack]" }),
    match({ id: "b", title: "Elden Ring Deluxe", matchScore: 0.3 }),
  ];

  it("renders results and selects on click", () => {
    const onSelect = vi.fn();
    wrap(
      <ResultsPane
        matches={matches}
        selectedId={null}
        onSelect={onSelect}
        isDownloaded={() => false}
        installedVersion={null}
        reliabilityFor={() => undefined}
        recommendedId="a"
        batchMode={false}
        batchSelected={new Set()}
        onToggleBatch={() => {}}
        compareIds={new Set()}
        onToggleCompare={() => {}}
        totalRawMatchesCount={matches.length}
        searchProgress={null}
        hasActiveFilters={false}
        onClearFilters={() => {}}
        weakCount={1}
        showWeakMatches={false}
        onToggleWeak={() => {}}
        sortBy="recommended"
        onSortChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/Elden Ring \[FitGirl Repack\]/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Elden Ring \[FitGirl Repack\]/));
    expect(onSelect).toHaveBeenCalledWith("a");
  });

  it("renders one row per source group and expands the other versions", () => {
    const newer = match({
      id: "newer",
      title: "Paint the Town Red v0.14.10",
      sourceName: "KNABEN",
      sourceId: "knaben",
      provider: "plugin",
      pluginId: "knaben",
    });
    const older = match({
      id: "older",
      title: "Paint the Town Red v0.14.7",
      sourceName: "KNABEN",
      sourceId: "knaben",
      provider: "plugin",
      pluginId: "knaben",
    });
    const other = match({
      id: "other",
      title: "Other Game",
      sourceName: "FitGirl",
      sourceId: "fitgirl",
      provider: "plugin",
      pluginId: "fitgirl",
    });
    const groups = [
      {
        id: "plugin:knaben",
        label: "KNABEN",
        provider: "plugin" as const,
        matches: [newer, older],
      },
      {
        id: "plugin:fitgirl",
        label: "FitGirl",
        provider: "plugin" as const,
        matches: [other],
      },
    ];
    const onToggleGroup = vi.fn();
    const props = {
      matches: [newer, older, other],
      selectedId: "older",
      onSelect: () => {},
      isDownloaded: () => false,
      installedVersion: null,
      reliabilityFor: () => undefined,
      recommendedId: "newer",
      batchMode: false,
      batchSelected: new Set<string>(),
      onToggleBatch: () => {},
      compareIds: new Set<string>(),
      onToggleCompare: () => {},
      totalRawMatchesCount: 3,
      searchProgress: null,
      hasActiveFilters: false,
      onClearFilters: () => {},
      weakCount: 0,
      showWeakMatches: false,
      onToggleWeak: () => {},
      sortBy: "recommended" as const,
      onSortChange: vi.fn(),
      groups,
      expandedGroups: new Set<string>(),
      onToggleGroup,
    };

    const view = wrap(<ResultsPane {...props} />);

    expect(screen.getByText("Versions: 2")).toBeInTheDocument();
    // Collapsed: the pinned representative (matches[0], the newer variant)
    // represents its group and never changes with selection — so the older
    // selected variant is hidden until the group is expanded. (getAllByText:
    // the title appears both in the pinned group header and in the row.)
    expect(screen.getAllByText("Paint the Town Red v0.14.10").length).toBeGreaterThan(0);
    expect(screen.queryByText("Paint the Town Red v0.14.7")).not.toBeInTheDocument();
    expect(screen.getByText("Other Game")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Versions: 2/ }));
    expect(onToggleGroup).toHaveBeenCalledWith("plugin:knaben");

    view.rerender(
      <LanguageProvider>
        <ResultsPane {...props} expandedGroups={new Set(["plugin:knaben"])} />
      </LanguageProvider>,
    );
    // Expanded: both variants are visible (newer also remains in the pinned header).
    expect(screen.getAllByText("Paint the Town Red v0.14.10").length).toBeGreaterThan(0);
    expect(screen.getByText("Paint the Town Red v0.14.7")).toBeInTheDocument();
  });

  it("explains hidden weak results above the list", () => {
    const onToggleWeak = vi.fn();
    wrap(
      <ResultsPane
        matches={[matches[0]]}
        selectedId={null}
        onSelect={() => {}}
        isDownloaded={() => false}
        installedVersion={null}
        reliabilityFor={() => undefined}
        recommendedId="a"
        batchMode={false}
        batchSelected={new Set()}
        onToggleBatch={() => {}}
        compareIds={new Set()}
        onToggleCompare={() => {}}
        totalRawMatchesCount={matches.length}
        searchProgress={null}
        hasActiveFilters={false}
        onClearFilters={() => {}}
        weakCount={2}
        hiddenWeakCount={2}
        showWeakMatches={false}
        onToggleWeak={onToggleWeak}
        sortBy="recommended"
        onSortChange={vi.fn()}
      />,
    );
    expect(screen.getByText("Only strong matches shown")).toBeInTheDocument();
    expect(screen.getByText(/2 lower-confidence/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 2 weaker matches" }));
    expect(onToggleWeak).toHaveBeenCalledTimes(1);
  });

  it("toggles batch selection when in batch mode", () => {
    const onToggleBatch = vi.fn();
    wrap(
      <ResultsPane
        matches={[matches[0]]}
        selectedId={null}
        onSelect={() => {}}
        isDownloaded={() => false}
        reliabilityFor={() => undefined}
        recommendedId={null}
        batchMode
        batchSelected={new Set()}
        onToggleBatch={onToggleBatch}
        compareIds={new Set()}
        onToggleCompare={() => {}}
        totalRawMatchesCount={1}
        searchProgress={null}
        hasActiveFilters={false}
        onClearFilters={() => {}}
        weakCount={0}
        showWeakMatches={false}
        onToggleWeak={() => {}}
        sortBy="recommended"
        onSortChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onToggleBatch).toHaveBeenCalledWith("a");
  });
});

describe("DownloadToolbar", () => {
  it("emits search changes and reveals the filter popover", () => {
    const onChange = vi.fn();
    wrap(
      <DownloadToolbar
        filters={DEFAULT_FILTERS}
        onChange={onChange}
        onClearFilters={() => {}}
        sourceFilterOptions={[{ id: "all", label: "All", count: 1 }]}
        groupOptions={[]}
        installedVersion={null}
        newerCount={0}
        shownCount={1}
        totalCount={1}
        presets={[]}
        activePresetId={null}
        onApplyPreset={() => {}}
        onSavePreset={() => {}}
        onDeletePreset={() => {}}
        batchMode={false}
        onToggleBatchMode={() => {}}
        selectedCount={0}
        backendQuery=""
        onBackendQueryChange={vi.fn()}
        onBackendQuerySubmit={vi.fn()}
      />,
    );
    // The toolbar now also renders a backend-query textbox; target the
    // filter-results box (aria-label from downloadModal.filterPlaceholder)
    // so this still exercises onChange with { searchQuery }.
    fireEvent.change(screen.getByRole("textbox", { name: /Filter results/ }), {
      target: { value: "elden" },
    });
    expect(onChange).toHaveBeenCalledWith({ searchQuery: "elden" });
    expect(screen.queryByText("Filter by source")).not.toBeInTheDocument();
  });
});

describe("QueuePreview", () => {
  it("renders active downloads", () => {
    const download = {
      id: "d1",
      kind: "torrent",
      name: "Elden Ring",
      sourceUri: "magnet:?xt=urn:btih:abc",
      savePath: "C:/Games",
      downloaded: 1024,
      totalSize: 2048,
      progress: 0.5,
      downloadSpeed: 2048,
      uploadSpeed: 0,
      peers: 3,
      seeds: 5,
      status: { kind: "downloading" },
      gameId: null,
      sourceName: "Source",
      addedAt: 1,
      files: [],
    } as unknown as TorrentDownload;

    wrap(<QueuePreview downloads={[download]} />);
    expect(screen.getByText("Elden Ring")).toBeInTheDocument();
  });
});
