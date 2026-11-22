import { useEffect, useMemo } from "react";
import { useDownloadLive } from "../../context/DownloadContext";
import {
  setBandwidthSpeeds,
  startBandwidthSampling,
} from "../../utils/bandwidthHistoryStore";

/**
 * Headless bridge that keeps the shared bandwidth window fed while the
 * user is anywhere in the app, not just on the Downloads page.
 */
export default function BandwidthRecorder() {
  const { activeDownloads } = useDownloadLive();
  const down = useMemo(() => activeDownloads.reduce((acc, d) => acc + (d.downloadSpeed || 0), 0), [activeDownloads]);
  const up = useMemo(() => activeDownloads.reduce((acc, d) => acc + (d.uploadSpeed || 0), 0), [activeDownloads]);

  useEffect(() => {
    setBandwidthSpeeds(down, up);
  }, [down, up]);

  useEffect(() => {
    startBandwidthSampling();
  }, []);

  return null;
}
