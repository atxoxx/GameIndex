import { describe, expect, it } from "vitest";
import { workshopDetailFrom } from "./workshopSource";

describe("workshopDetailFrom", () => {
  it("maps the workshop payload into a detail with tags and required items", () => {
    const detail = workshopDetailFrom(
      {
        publishedfileid: "123",
        title: "Test Item",
        creator: "76561198000000000",
        description: "Line one\nLine two",
        preview_url: "https://cdn.example/preview.jpg",
        file_size: 2048,
        time_updated: "1700000000",
        subscriptions: 1234,
        favorited: 56,
        tags: [{ tag: "Maps" }, { tag: "Tools" }, { tag: "Maps" }],
        children: [
          { publishedfileid: "456" },
          { publishedfileid: "789" },
          { publishedfileid: "456" },
        ],
        images: [{ url: "https://cdn.example/one.jpg" }],
        additional_previews: [{ url: "https://cdn.example/preview.jpg" }],
        videos: [],
      },
      { "456": "Required Base" },
    );

    expect(detail.summary.id).toBe("123");
    expect(detail.summary.name).toBe("Test Item");
    expect(detail.description).toContain("Line one");
    expect(detail.files[0]).toMatchObject({
      id: "123",
      sizeBytes: 2048,
      downloadKind: "steam",
      isPrimary: true,
    });

    // Preview first, then extra images, de-duplicated.
    expect(detail.gallery).toEqual([
      "https://cdn.example/preview.jpg",
      "https://cdn.example/one.jpg",
    ]);

    expect(detail.tags).toEqual(["Maps", "Tools"]);
    expect(detail.dependencies).toEqual([
      {
        id: "456",
        title: "Required Base",
        url: "https://steamcommunity.com/sharedfiles/filedetails/?id=456",
      },
      {
        id: "789",
        title: undefined,
        url: "https://steamcommunity.com/sharedfiles/filedetails/?id=789",
      },
    ]);
  });

  it("accepts the legacy string/number children and tag shapes", () => {
    const detail = workshopDetailFrom({
      publishedfileid: "42",
      title: "Legacy Item",
      tags: ["Maps", "Tools"],
      children: ["9", 10, "9"],
    });

    expect(detail.tags).toEqual(["Maps", "Tools"]);
    expect(detail.dependencies?.map((dependency) => dependency.id)).toEqual([
      "9",
      "10",
    ]);
    expect(detail.links?.[0].url).toContain("id=42");
  });

  it("rejects a record without a published file id", () => {
    expect(() => workshopDetailFrom({ title: "No id" })).toThrow(
      "Workshop item not found",
    );
  });
});
