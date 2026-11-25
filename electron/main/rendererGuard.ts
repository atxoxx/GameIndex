import { shell, type WebContents } from "electron";

import { emit } from "./ipc";
import { isAuthWindowContents, isAuthWindowCreationInProgress } from "./surfaces/authWindow";
import {
  isResolverWindowContents,
  isResolverWindowCreationInProgress,
} from "./features/extras/resolver";

/** Install the default navigation policy for ordinary app renderer windows. */
export function installRendererGuard(contents: WebContents): void {
  if (contents.getType() !== "window") return;
  // Login and resolver windows install their own scoped navigation policies.
  if (isAuthWindowCreationInProgress() || isAuthWindowContents(contents)) return;
  if (isResolverWindowCreationInProgress() || isResolverWindowContents(contents)) return;

  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  contents.on("will-navigate", (event, url) => {
    const devServer = process.env.ELECTRON_RENDERER_URL;
    const allowed =
      url.startsWith("file://") ||
      url.startsWith("giasset://") ||
      (devServer ? url.startsWith(devServer) : false);
    if (allowed) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });

  contents.on("render-process-gone", (_event, details) => {
    console.error("[renderer] process gone:", details.reason);
    emit("__gi_renderer-gone", details.reason);
  });
}
