import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureView,
} from "../../../shared/resolver";

export type ResolverCapturePhase =
  | "awaiting-confirmation"
  | "downloading"
  | "importing"
  | "imported"
  | "failed";

/**
 * Derive the visible capture phase from the backend lifecycle. `started`
 * only explains how a native request began; it must not hide importing or
 * confirmed progress.
 */
export function resolverCapturePhase(
  capture: ResolverCaptureView,
  request?: ResolverCaptureConfirmationRequest,
): ResolverCapturePhase {
  if (capture.state === "imported") return "imported";
  if (capture.state === "failed") return "failed";
  if (capture.state === "importing") return "importing";
  if (capture.state === "staging") {
    if (capture.confirmed) return "downloading";
    if (request?.started && request.paused === false) return "downloading";
    return "awaiting-confirmation";
  }
  return "awaiting-confirmation";
}

export function resolverCaptureIsActive(
  capture: ResolverCaptureView,
  request?: ResolverCaptureConfirmationRequest,
): boolean {
  const phase = resolverCapturePhase(capture, request);
  return phase === "downloading" || phase === "importing";
}
