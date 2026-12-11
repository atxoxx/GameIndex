import { useCallback, useState } from "react";
import type {
  CacheFilter,
  DownloadTypeFilter,
  PlatformFilter,
  SortKey,
} from "./types";
import { readJson, writeJson } from "../../utils/persistedJson";

/** The complete, persistable filter/sort state of the results toolbar. */
export interface DownloadFilters {
  searchQuery: string;
  sourceFilter: string;
  groupFilter: string;
  platformFilter: PlatformFilter;
  typeFilter: DownloadTypeFilter;
  cacheFilter: CacheFilter;
  updatesOnly: boolean;
  directOnly: boolean;
  sortBy: SortKey;
}

export const DEFAULT_FILTERS: DownloadFilters = {
  searchQuery: "",
  sourceFilter: "all",
  groupFilter: "all",
  platformFilter: "all",
  typeFilter: "all",
  cacheFilter: "all",
  updatesOnly: false,
  directOnly: false,
  sortBy: "recommended",
};

export interface FilterPreset {
  id: string;
  name: string;
  filters: DownloadFilters;
}

const PRESETS_KEY = "gamelib-download-filter-presets";
const LAST_KEY = "gamelib-download-last-filters";
const MAX_PRESETS = 12;

/** Filters carried over from the previous session (defaults merged in). */
export function loadLastFilters(): DownloadFilters {
  const stored = readJson<Partial<DownloadFilters>>(LAST_KEY, {});
  return { ...DEFAULT_FILTERS, ...stored };
}

/** Remember the current filters for the next time the modal opens. */
export function saveLastFilters(filters: DownloadFilters): void {
  writeJson(LAST_KEY, filters);
}

interface FilterPresetsApi {
  presets: FilterPreset[];
  savePreset: (name: string, filters: DownloadFilters) => void;
  deletePreset: (id: string) => void;
}

/** Named filter presets, persisted to localStorage. */
export function useFilterPresets(): FilterPresetsApi {
  const [presets, setPresets] = useState<FilterPreset[]>(() =>
    readJson<FilterPreset[]>(PRESETS_KEY, []),
  );

  const mutate = useCallback(
    (updater: (prev: FilterPreset[]) => FilterPreset[]) => {
      setPresets((prev) => {
        const next = updater(prev);
        writeJson(PRESETS_KEY, next);
        return next;
      });
    },
    [],
  );

  const savePreset = useCallback(
    (name: string, filters: DownloadFilters) => {
      const trimmed = name.trim() || "Preset";
      mutate((prev) => {
        const withoutDuplicate = prev.filter(
          (p) => p.name.toLowerCase() !== trimmed.toLowerCase(),
        );
        const preset: FilterPreset = {
          id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: trimmed,
          filters,
        };
        return [...withoutDuplicate, preset].slice(-MAX_PRESETS);
      });
    },
    [mutate],
  );

  const deletePreset = useCallback(
    (id: string) => mutate((prev) => prev.filter((p) => p.id !== id)),
    [mutate],
  );

  return { presets, savePreset, deletePreset };
}
