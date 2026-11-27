// @vitest-environment node
import { describe, expect, it } from "vitest";
import { itchGameUrl } from "./urls";

describe("itchGameUrl", () => {
  it("keeps route slugs unchanged", () => {
    expect(itchGameUrl("author/game-name")).toBe("https://author.itch.io/game-name");
  });

  it("percent-encodes non-ASCII absolute URLs before they become headers", () => {
    expect(itchGameUrl("https://author.itch.io/game–name")).toBe(
      "https://author.itch.io/game%E2%80%93name",
    );
  });
});
