/** Renderer mirror of `electron/main/features/cleanup` contracts. */
export const DEFAULT_RETENTION_DAYS = 7;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 365;

export type CleanupCategory =
  | "metadata"
  | "storeCache"
  | "news"
  | "achievements"
  | "artwork";

export interface CleanupCategoryResult {
  bytes: number;
  count: number;
  /** Files/rows still inside a grace period (artwork only, currently). */
  deferredCount?: number;
}

export interface CleanupRunSummary {
  at: number;
  retentionDays: number;
  trigger: "auto" | "manual";
  totalBytes: number;
  totalCount: number;
  categories: Partial<Record<CleanupCategory, CleanupCategoryResult>>;
}

export interface CleanupSettings {
  retentionDays: number;
  auto: boolean;
  lastRun: CleanupRunSummary | null;
}

export interface CleanupPreview {
  retentionDays: number;
  cutoff: number;
  categories: Record<CleanupCategory, CleanupCategoryResult>;
  totalBytes: number;
  totalCount: number;
}

export interface CleanupRunResult extends CleanupPreview {
  trigger: "auto" | "manual";
  errors: string[];
}
