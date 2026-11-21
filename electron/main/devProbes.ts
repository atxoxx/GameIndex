/**
 * Development / smoke-test command probes.
 *
 * These were registered inline in `index.ts`, which mixed boot wiring with
 * debug-only commands and left them available in packaged builds. They now
 * live in one registrar and are only installed for unpackaged builds, tests,
 * or an explicit smoke run.
 *
 * `__app_version` is deliberately NOT here: the preload shim calls it in
 * production, so it stays registered unconditionally in `index.ts`.
 */
import { app, net } from "electron";
import { registerCommand } from "./ipc";
import { readTelemetry, startTelemetry, telemetryDiagnostics } from "./features/telemetry";

export function devProbesEnabled(): boolean {
  return (
    !app.isPackaged ||
    process.env.NODE_ENV === "test" ||
    process.env.GI_SMOKE_TEST === "1" ||
    Boolean(process.env.GI_SMOKE_COMMANDS)
  );
}

/** Register the `__*probe` diagnostics family when probes are enabled. */
export function registerDevProbes(): void {
  if (!devProbesEnabled()) return;

  // Diagnostics probe used by the smoke harness: shows what the telemetry
  // sources currently report (`GI_SMOKE_COMMANDS|__telemetry_readout`).
  registerCommand(
    "__telemetry_readout",
    (args) => {
      const exePath = typeof args.exePath === "string" ? args.exePath : "";
      const pid = Number(args.pid ?? 0) || 0;
      const gameId = typeof args.gameId === "string" ? args.gameId : undefined;
      startTelemetry();
      return {
        ...readTelemetry(exePath, pid, gameId),
        diagnostics: telemetryDiagnostics(),
      };
    },
    { override: true },
  );

  registerCommand(
    "__app_paths",
    () => ({
      userData: app.getPath("userData"),
      appData: app.getPath("appData"),
      documents: app.getPath("documents"),
      pictures: app.getPath("pictures"),
      videos: app.getPath("videos"),
    }),
    { override: true },
  );

  // Smoke-harness helper: verify that the giasset:// protocol really serves a
  // stored artwork file (the renderer-side URL rewriting is only half).
  registerCommand(
    "__asset_probe",
    async (args) => {
      const url = String(args.url ?? "");
      const response = await net.fetch(url);
      const buffer = await response.arrayBuffer();
      return {
        status: response.status,
        bytes: buffer.byteLength,
        type: response.headers.get("content-type"),
      };
    },
    { override: true },
  );

  // Packaging check: proves a runtime dependency really loads from the asar.
  registerCommand(
    "__module_probe",
    async (args) => {
      const name = String(args.name ?? "");
      if (!name) throw new Error("__module_probe expects a module name");
      const loaded = (await import(name)) as Record<string, unknown>;
      return { module: name, exports: Object.keys(loaded).slice(0, 24) };
    },
    { override: true },
  );
}
