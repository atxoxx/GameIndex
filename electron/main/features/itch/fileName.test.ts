import { describe, expect, it } from "vitest";
import {
  extensionFromContentType,
  extensionFromDisposition,
  extensionFromUrl,
  itchDownloadFileName,
} from "./fileName";

describe("extensionFromUrl", () => {
  it("reads the extension off the signed CDN path", () => {
    expect(
      extensionFromUrl(
        "https://w3g3a5v6.ssl.hwcdn.net/upload2/game/1234/5678/9012.zip?GoogleAccessId=x&Expires=1",
      ),
    ).toBe(".zip");
    expect(
      extensionFromUrl("https://cdn.example.com/files/My%20Game%20(Windows).RAR?sig=1"),
    ).toBe(".rar");
  });

  it("returns null for opaque paths and junk", () => {
    expect(extensionFromUrl("https://cdn.example.com/upload/9012?sig=1")).toBeNull();
    expect(extensionFromUrl("https://cdn.example.com/upload/9012.")).toBeNull();
    expect(extensionFromUrl("not a url")).toBeNull();
  });
});

describe("extensionFromContentType", () => {
  it("maps the archive and binary types itch serves", () => {
    expect(extensionFromContentType("application/zip")).toBe(".zip");
    expect(extensionFromContentType("application/x-7z-compressed; charset=binary")).toBe(".7z");
    expect(extensionFromContentType("application/x-msdownload")).toBe(".exe");
    expect(extensionFromContentType("application/vnd.rar")).toBe(".rar");
  });

  it("ignores generic and page types", () => {
    expect(extensionFromContentType("application/octet-stream")).toBeNull();
    expect(extensionFromContentType("text/html; charset=utf-8")).toBeNull();
    expect(extensionFromContentType(null)).toBeNull();
  });
});

describe("extensionFromDisposition", () => {
  it("reads the author's file name from the CDN header", () => {
    expect(extensionFromDisposition('attachment; filename="TreesHateYou.zip"')).toBe(".zip");
    expect(extensionFromDisposition("attachment; filename=Game.7z")).toBe(".7z");
    expect(
      extensionFromDisposition("attachment; filename*=UTF-8''My%20Game%20(Windows).rar"),
    ).toBe(".rar");
  });

  it("returns null when the header carries no extension", () => {
    expect(extensionFromDisposition("attachment; filename=download")).toBeNull();
    expect(extensionFromDisposition(null)).toBeNull();
  });
});

describe("itchDownloadFileName", () => {
  it("appends the resolved extension to an upload label", () => {
    expect(itchDownloadFileName("Windows build", ".zip")).toBe("Windows build.zip");
    expect(itchDownloadFileName("TreesHateYou", ".rar")).toBe("TreesHateYou.rar");
  });

  it("keeps a name that already carries an extension", () => {
    expect(itchDownloadFileName("TreesHateYou.zip", ".zip")).toBe("TreesHateYou.zip");
    expect(itchDownloadFileName("Game.pak", ".zip")).toBe("Game.pak");
  });

  it("treats a version suffix as part of the name, not an extension", () => {
    expect(itchDownloadFileName("Game 1.0", ".zip")).toBe("Game 1.0.zip");
  });

  it("sanitises characters Windows and Linux reject", () => {
    expect(itchDownloadFileName('My: Game? <v2>|*.zip', ".zip")).toBe("My Game v2 .zip");
    expect(itchDownloadFileName("  trailing.  ", ".zip")).toBe("trailing.zip");
  });

  it("falls back to a stable name and never doubles the extension", () => {
    expect(itchDownloadFileName("", null)).toBe("itch-download");
    expect(itchDownloadFileName("   ", ".zip")).toBe("itch-download.zip");
    expect(itchDownloadFileName("Build", null)).toBe("Build");
  });
});
