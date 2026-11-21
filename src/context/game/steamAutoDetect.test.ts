import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isSteamAutoDetectEnabled,
  STEAM_AUTO_DETECT_STORAGE_KEY,
} from "./steamAutoDetect";

describe("isSteamAutoDetectEnabled", () => {
  beforeEach(() => {
    localStorage.removeItem(STEAM_AUTO_DETECT_STORAGE_KEY);
  });

  afterEach(() => {
    localStorage.removeItem(STEAM_AUTO_DETECT_STORAGE_KEY);
  });

  it("is enabled when the stored value is \"true\"", () => {
    localStorage.setItem(STEAM_AUTO_DETECT_STORAGE_KEY, "true");
    expect(isSteamAutoDetectEnabled()).toBe(true);
  });

  it("is disabled only when the stored value is exactly \"false\"", () => {
    localStorage.setItem(STEAM_AUTO_DETECT_STORAGE_KEY, "false");
    expect(isSteamAutoDetectEnabled()).toBe(false);
  });

  it("is enabled when the key is absent", () => {
    expect(isSteamAutoDetectEnabled()).toBe(true);
  });

  it("is enabled for any other stored value", () => {
    localStorage.setItem(STEAM_AUTO_DETECT_STORAGE_KEY, "1");
    expect(isSteamAutoDetectEnabled()).toBe(true);
  });

  it("is disabled when storage throws", () => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error("blocked");
    };
    try {
      expect(isSteamAutoDetectEnabled()).toBe(false);
    } finally {
      Storage.prototype.getItem = original;
    }
  });
});
