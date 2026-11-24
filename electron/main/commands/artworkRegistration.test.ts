/**
 * Single-registration and catalog placement for artwork/media commands.
 *
 * `store_artwork_file` belongs to the metadata registrar only; the older
 * stores copy used to win through `override: true`. `media_thumbnail_path` is
 * a real renderer command owned by the media registrar, with no provider-error
 * wrapper around its honest `null` fallback.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..", "..", "..");

function read(relative: string): string {
  return fs.readFileSync(path.join(projectRoot, relative), "utf8");
}

describe("store_artwork_file registration", () => {
  it("is not registered by the stores command module", () => {
    const stores = read("electron/main/commands/stores.ts");
    expect(stores).not.toMatch(/\bstore_artwork_file\s*:/);
    expect(stores).not.toContain("features/stores/artwork");
  });

  it("has exactly one command definition, in the metadata module", () => {
    const metadata = read("electron/main/commands/metadata.ts");
    const occurrences = metadata.match(/\bstore_artwork_file\s*:/g) ?? [];
    expect(occurrences).toHaveLength(1);
    expect(metadata).toContain('from "../features/metadata/artwork"');
  });

  it("has exactly one implementation and no superseded store-side copy", () => {
    const implementation = read("electron/main/features/metadata/artwork.ts");
    expect(implementation.match(/export async function storeArtworkFile\b/g) ?? []).toHaveLength(1);
    expect(fs.existsSync(path.join(projectRoot, "electron/main/features/stores/artwork.ts"))).toBe(
      false,
    );
  });
});

describe("media_thumbnail_path registration", () => {
  it("belongs to the media registrar, not metadata", () => {
    const media = read("electron/main/commands/media.ts");
    expect(media.match(/\bmedia_thumbnail_path\s*:/g) ?? []).toHaveLength(1);
    expect(media).toContain('from "../features/media/captureThumbs"');
    expect(media).toContain("registerCommands(mediaCommands, { override: true })");
    // No metadata provider-failure wrapper: a failed derivative is `null`.
    expect(media).not.toContain("providerIssue");

    expect(read("electron/main/commands/metadata.ts")).not.toMatch(
      /\bmedia_thumbnail_path\s*:/,
    );
  });

  it("is catalogued and mirrored in the generated command list", () => {
    expect(read("electron/main/commands/commandCatalog.ts")).toContain(
      '"media_thumbnail_path"',
    );
    expect(read("electron/main/commands/COMMANDS.txt")).toMatch(
      /^media_thumbnail_path$/m,
    );
  });
});
