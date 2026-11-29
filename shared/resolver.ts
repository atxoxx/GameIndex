/** Shared contract for the GameIndex Browser resolver chrome and capture tray. */
export type ResolverCaptureKind = "file" | "torrent" | "magnet" | "multipart";
export type ResolverCaptureState =
  | "available"
  | "staging"
  | "completed"
  | "failed"
  | "importing"
  | "imported"
  | "dismissed";

export interface ResolverCaptureView {
  id: string;
  groupId?: string;
  groupKey?: string;
  url: string;
  filename: string;
  host: string;
  kind: ResolverCaptureKind;
  state: ResolverCaptureState;
  receivedBytes: number;
  totalBytes: number | null;
  mimeType?: string | null;
  retryable: boolean;
  confirmed: boolean;
  sourcePage?: string | null;
  speedBytesPerSecond?: number;
  error?: string | null;
  downloadId?: string | null;
  partCount?: number;
}

export interface ResolverBrowserState {
  sessionId: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  savePath: string;
  autoExtract: boolean;
  captures: ResolverCaptureView[];
}

export interface ResolverTorrentSelectionRequest {
  sessionId: string;
  captureId: string;
  downloadId: string;
  sourceUri: string;
  title: string;
  fileSize: string;
  files: Array<{ name: string; size: number }>;
  savePath: string;
  gameId: string | null;
  gameName: string;
  gamePoster?: string | null;
  sourceName: string;
  autoExtract: boolean;
  referer?: string | null;
}

/** A site download click that needs confirmation in the owning Download modal. */
export interface ResolverCaptureConfirmationRequest {
  sessionId: string;
  capture: ResolverCaptureView;
  savePath: string;
  gameName: string;
  autoExtract: boolean;
  /** True when Electron already started the request before confirmation. */
  started: boolean;
  /** True when main successfully paused that started request. */
  paused: boolean;
}

/** Capture snapshots sent to the owning Download modal for live progress. */
export interface ResolverCaptureListUpdate {
  sessionId: string;
  captures: ResolverCaptureView[];
  savePath?: string;
  autoExtract?: boolean;
}
