import type { PortSourceId, PortSourceProject } from "../../../../../src/types/port";

export interface SourceProgress {
  /** Entries fetched so far. */
  done: number;
  /** Expected entries, 0 while unknown. */
  total: number;
}

export interface SourceFetchOptions {
  onProgress?: (progress: SourceProgress) => void;
  /** Report how many detail pages failed (the rows are still usable). */
  onDegraded?: (degraded: number) => void;
  /** Cooperative cancellation: adapters stop between pages when this is true. */
  isCancelled?: () => boolean;
}

/** One site adapter. It fetches and normalizes; merging happens elsewhere. */
export interface PortSourceAdapter {
  id: PortSourceId;
  fetchProjects(options?: SourceFetchOptions): Promise<PortSourceProject[]>;
}
