import { describe, expect, it } from "vitest";
import type {
  ResolverCaptureConfirmationRequest,
  ResolverCaptureView,
} from "../../../shared/resolver";
import { resolverCapturePhase } from "./resolverCaptureState";

const capture: ResolverCaptureView = {
  id: "capture-1",
  url: "https://example.com/Game.zip",
  filename: "Game.zip",
  host: "example.com",
  kind: "file",
  state: "staging",
  receivedBytes: 10,
  totalBytes: 100,
  retryable: false,
  confirmed: true,
};

const request: ResolverCaptureConfirmationRequest = {
  sessionId: "resolver-1",
  capture,
  savePath: "C:/Downloads",
  gameName: "Game",
  autoExtract: false,
  started: true,
  paused: false,
};

describe("resolverCapturePhase", () => {
  it("keeps confirmed native downloads in downloading state", () => {
    expect(resolverCapturePhase(capture, request)).toBe("downloading");
  });

  it("shows importing even when the native request already started", () => {
    expect(resolverCapturePhase({ ...capture, state: "importing" }, request)).toBe("importing");
  });

  it("keeps an unconfirmed paused native request awaiting confirmation", () => {
    expect(resolverCapturePhase(
      { ...capture, confirmed: false },
      { ...request, paused: true },
    )).toBe("awaiting-confirmation");
  });

  it("shows progress when an unconfirmed native request could not be paused", () => {
    expect(resolverCapturePhase({ ...capture, confirmed: false }, request)).toBe("downloading");
  });
});
