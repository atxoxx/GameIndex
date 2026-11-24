import type { ContextMenuItem } from "../ui/ContextMenu";
import type { TorrentDownload } from "../../types/download";

/** Menu data owned by the downloads page so windowed rows can unmount safely. */
export interface DownloadMenuState {
  download: TorrentDownload;
  x: number;
  y: number;
  items: ContextMenuItem[];
  displayName: string;
  statusLabel: string;
}
