import { describe, expect, it } from "vitest";
import {
  extractStartupAssets,
  findMissingOnDemandChunks,
  findStartupCompositionViolations,
  ON_DEMAND_CHUNKS,
  STARTUP_FORBIDDEN_CHUNKS,
} from "./check-bundle.mjs";

const startupHtml = (extra = "") => `<!doctype html>
<html>
  <head>
    <link rel="preload" href="./fonts/outfit-700-latin.woff2" as="font" />
    <script type="module" crossorigin src="./assets/index-abc123.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/react-vendor-abc123.js">
    <link rel="stylesheet" crossorigin href="./assets/index-abc123.css">
    ${extra}
  </head>
</html>`;

describe("startup composition checks", () => {
  it("collects the scripts, modulepreloads and stylesheets the browser fetches", () => {
    const assets = extractStartupAssets(startupHtml());

    expect(assets).toEqual([
      { kind: "script", href: "./assets/index-abc123.js" },
      { kind: "modulepreload", href: "./assets/react-vendor-abc123.js" },
      { kind: "stylesheet", href: "./assets/index-abc123.css" },
    ]);
  });

  it("accepts the normal shell preload set", () => {
    expect(findStartupCompositionViolations(startupHtml())).toEqual([]);
  });

  it("fails when a heavy on-demand chunk is preloaded", () => {
    const violations = findStartupCompositionViolations(
      startupHtml(
        '<link rel="modulepreload" href="./assets/hls-def456.js">' +
          '<link rel="modulepreload" href="./assets/nostr-def456.js">' +
          '<link rel="modulepreload" href="./assets/html2canvas-def456.js">',
      ),
    );

    expect(violations).toHaveLength(3);
    expect(violations.join("\n")).toContain("hls-def456.js");
    expect(violations.join("\n")).toContain("nostr-def456.js");
    expect(violations.join("\n")).toContain("html2canvas-def456.js");
  });

  it("fails when a locale or guide pack enters the startup graph", () => {
    const violations = findStartupCompositionViolations(
      startupHtml(
        '<link rel="modulepreload" href="./assets/ru-def456.js">' +
          '<script type="module" src="./assets/docsDe-def456.js"></script>',
      ),
    );

    expect(violations).toHaveLength(2);
    expect(violations.join("\n")).toContain("ru-def456.js");
    expect(violations.join("\n")).toContain("docsDe-def456.js");
  });

  it("fails when the launch-only resize handles are eagerly linked", () => {
    const violations = findStartupCompositionViolations(
      startupHtml(
        '<link rel="modulepreload" href="./assets/ResizeHandles-def456.js">',
      ),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("ResizeHandles-def456.js");
  });

  it("fails when a detail stylesheet is linked at startup", () => {
    const violations = findStartupCompositionViolations(
      startupHtml(
        '<link rel="stylesheet" href="./assets/game-page-def456.css">' +
          '<link rel="stylesheet" href="./assets/crackwatch-def456.css">',
      ),
    );

    expect(violations).toHaveLength(2);
    expect(violations.join("\n")).toContain("game-page-def456.css");
    expect(violations.join("\n")).toContain("crackwatch-def456.css");
  });

  it("keeps every documented on-demand chunk covered by a rule", () => {
    const labels = STARTUP_FORBIDDEN_CHUNKS.map((rule) => rule.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        "Big Screen layout",
        "html2canvas",
        "hls.js",
        "nostr stack",
        "qrcode",
        "base locale dictionary",
        "docs locale pack",
        "launch-only resize handles",
        "detail page stylesheet",
        "CrackWatch stylesheet",
      ]),
    );
  });

  it("requires every on-demand chunk to still exist as a separate asset", () => {
    const files = [
      "BigScreenLayout-abc.js",
      "html2canvas-abc.js",
      "hls-abc.js",
      "nostr-abc.js",
      "qrcode-abc.js",
      "de-abc.js",
      "docsEn-abc.js",
      "ResizeHandles-abc.js",
      "mo2Storage-abc.js",
      "mo2Selection-abc.js",
      "game-page-abc.css",
      "crackwatch-abc.css",
    ];
    expect(findMissingOnDemandChunks(files)).toEqual([]);
    expect(ON_DEMAND_CHUNKS).toHaveLength(files.length);

    expect(
      findMissingOnDemandChunks(files.filter((file) => !file.startsWith("ResizeHandles-"))),
    ).toEqual([
      "on-demand chunk missing: launch-only resize handles was merged or removed",
    ]);
    expect(
      findMissingOnDemandChunks(files.filter((file) => !file.startsWith("game-page-"))),
    ).toEqual([
      "on-demand chunk missing: detail page stylesheet was merged or removed",
    ]);
  });
});
