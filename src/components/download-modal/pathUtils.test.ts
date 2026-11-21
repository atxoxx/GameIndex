import { describe, expect, it } from "vitest";
import {
  FALLBACK_FOLDER_NAME,
  downloadFolderFor,
  joinPath,
  sanitizeFileName,
  sanitizeFolderName,
  toDisplayPath,
  toEnginePath,
} from "./pathUtils";

describe("sanitizeFolderName", () => {
  it("removes characters Windows rejects", () => {
    expect(sanitizeFolderName('Half-Life: Alyx? <GOTY>|*"')).toBe("Half-Life Alyx GOTY");
  });

  it("drops trailing dots and spaces", () => {
    expect(sanitizeFolderName("Doom Eternal... ")).toBe("Doom Eternal");
  });

  it("rescues reserved device names", () => {
    expect(sanitizeFolderName("CON")).toBe("_CON");
    expect(sanitizeFolderName("con.txt")).toBe("_con.txt");
    expect(sanitizeFolderName("COM1")).toBe("_COM1");
    expect(sanitizeFolderName("LPT9")).toBe("_LPT9");
  });

  it("does not mangle ordinary names like Console", () => {
    expect(sanitizeFolderName("Console")).toBe("Console");
  });

  it("caps very long names without splitting emoji", () => {
    const long = "🎮".repeat(120);
    const safe = sanitizeFolderName(long);
    expect(Array.from(safe).length).toBeLessThanOrEqual(80);
    expect(safe).not.toContain("\uFFFD");
  });

  it("keeps non-Latin names", () => {
    expect(sanitizeFolderName("Элден Ринг")).toBe("Элден Ринг");
    expect(sanitizeFolderName("艾尔登法环")).toBe("艾尔登法环");
  });

  it("falls back when nothing usable remains", () => {
    expect(sanitizeFolderName("... ")).toBe(FALLBACK_FOLDER_NAME);
    expect(sanitizeFolderName("")).toBe(FALLBACK_FOLDER_NAME);
    expect(sanitizeFolderName("", "Untitled")).toBe("Untitled");
  });
});

describe("sanitizeFileName", () => {
  it("keeps the extension and strips separators", () => {
    expect(sanitizeFileName("My:Game/v1.0.zip")).toBe("MyGamev1.0.zip");
  });

  it("handles a trailing dot and reserved stem", () => {
    expect(sanitizeFileName("NUL.bin")).toBe("_NUL.bin");
    expect(sanitizeFileName("setup.exe. ")).toBe("setup.exe");
  });
});

describe("joinPath", () => {
  it("keeps backslash style and avoids doubled separators", () => {
    expect(joinPath("D:\\Games\\", "\\Skyrim")).toBe("D:\\Games\\Skyrim");
  });

  it("keeps forward slash style", () => {
    expect(joinPath("/mnt/games/", "Skyrim")).toBe("/mnt/games/Skyrim");
  });
});

describe("downloadFolderFor", () => {
  it("returns an empty folder until a path is picked", () => {
    expect(downloadFolderFor(null, "Skyrim", true)).toBe("");
    expect(downloadFolderFor("  ", "Skyrim", true)).toBe("");
  });

  it("adds the game subfolder by default", () => {
    expect(downloadFolderFor("D:\\Games", "Skyrim", true)).toBe("D:/Games/Skyrim");
  });

  it("skips the subfolder when the user turns it off", () => {
    expect(downloadFolderFor("D:\\Games", "Skyrim", false)).toBe("D:/Games");
  });

  it("does not add the folder twice, even with different casing or separators", () => {
    expect(downloadFolderFor("D:/Games/skyrim", "Skyrim", true)).toBe("D:/Games/skyrim");
    expect(downloadFolderFor("D:\\Games\\Skyrim\\", "Skyrim", true)).toBe("D:/Games/Skyrim");
  });

  it("sanitises the game folder before appending", () => {
    expect(downloadFolderFor("D:/Games", "A: B?", true)).toBe("D:/Games/A B");
  });

  it("handles a drive root", () => {
    expect(downloadFolderFor("D:\\", "Skyrim", true)).toBe("D:/Skyrim");
  });
});

describe("path display", () => {
  it("sends forward slashes to the backend", () => {
    expect(toEnginePath("D:\\Games\\Skyrim")).toBe("D:/Games/Skyrim");
  });

  it("formats the path with the requested separator", () => {
    expect(toDisplayPath("D:/Games/Skyrim", "\\")).toBe("D:\\Games\\Skyrim");
    expect(toDisplayPath("D:\\Games\\Skyrim", "/")).toBe("D:/Games/Skyrim");
  });
});
