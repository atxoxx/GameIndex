import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The About card and the media spotlight both ask for the same bundle while a
 * game page mounts. On the first open of a session that used to race two
 * six-language Steam fetches and two full payload copies over IPC, on the
 * busiest frames of the page. The loader must coalesce them.
 */
const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import { getAboutBundle, resetAboutBundleCacheForTests } from "./aboutBundle";

const emptyBundle = { byLanguage: {}, defaultLanguage: "english" };

beforeEach(() => {
  invokeMock.mockReset();
  resetAboutBundleCacheForTests();
});

describe("getAboutBundle", () => {
  it("coalesces concurrent callers into one IPC request", async () => {
    invokeMock.mockResolvedValue(emptyBundle);

    const about = getAboutBundle(1091500, "Cyberpunk 2077");
    const media = getAboutBundle(1091500, "Cyberpunk 2077");

    expect(media).toBe(about);
    await expect(about).resolves.toBe(emptyBundle);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("get_about_bundle", {
      steamAppId: 1091500,
      gameName: "Cyberpunk 2077",
    });
  });

  it("reuses a recent result for a late mount", async () => {
    invokeMock.mockResolvedValue(emptyBundle);

    await getAboutBundle(1091500, "Cyberpunk 2077");
    await getAboutBundle(1091500, "  cyberpunk 2077 ");

    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it("treats a 0 app id as absent so both call shapes share a key", async () => {
    invokeMock.mockResolvedValue(emptyBundle);

    const fromGame = getAboutBundle(0, "Minecraft");
    const fromSpotlight = getAboutBundle(null, "Minecraft");

    expect(fromSpotlight).toBe(fromGame);
    await fromGame;
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("get_about_bundle", {
      steamAppId: undefined,
      gameName: "Minecraft",
    });
  });

  it("does not cache a failed request", async () => {
    invokeMock.mockRejectedValueOnce(new Error("offline"));
    await expect(getAboutBundle(1091500, "Cyberpunk 2077")).rejects.toThrow(
      "offline",
    );

    invokeMock.mockResolvedValue(emptyBundle);
    await getAboutBundle(1091500, "Cyberpunk 2077");

    expect(invokeMock).toHaveBeenCalledTimes(2);
  });
});
