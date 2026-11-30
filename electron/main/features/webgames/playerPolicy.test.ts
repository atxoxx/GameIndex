import { describe, expect, it } from "vitest";
import {
  isTopLevelPopupAllowed,
  isTopLevelWebGameSource,
  shouldHandOffToBrowser,
  supportsWebGameCreator,
  webGamePlayerKey,
} from "./playerPolicy";

describe("web-game player policy", () => {
  it("loads sources that refuse framing top-level in one reused window", () => {
    expect(isTopLevelWebGameSource("spawn")).toBe(true);
    expect(isTopLevelWebGameSource("gx")).toBe(false);
    expect(webGamePlayerKey("spawn", "abc")).toBe("spawn");
    expect(webGamePlayerKey("spawn", "other")).toBe("spawn");
    expect(webGamePlayerKey("gx", "abc")).toBe("gx:abc");
  });

  it("only exposes the hosted creator for portals that have one", () => {
    expect(supportsWebGameCreator("spawn")).toBe(true);
    expect(supportsWebGameCreator("gx")).toBe(false);
  });

  it("hands a 403 document to the system browser", () => {
    expect(shouldHandOffToBrowser(403)).toBe(true);
    expect(shouldHandOffToBrowser(200)).toBe(false);
    expect(shouldHandOffToBrowser(404)).toBe(false);
  });

  it("keeps portal/auth popups in the player session", () => {
    expect(isTopLevelPopupAllowed("https://www.spawn.co/?auth=sign-in")).toBe(true);
    expect(isTopLevelPopupAllowed("https://accounts.google.com/o/oauth2")).toBe(true);
    expect(isTopLevelPopupAllowed("https://discord.com/oauth2/authorize")).toBe(true);
    expect(isTopLevelPopupAllowed("https://example.com/popup")).toBe(false);
    expect(isTopLevelPopupAllowed("javascript:alert(1)")).toBe(false);
  });
});
