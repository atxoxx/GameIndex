import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("app-wide typography", () => {
  it("keeps text shaping and rasterization in the root theme layer", () => {
    const theme = read("./theme.css");

    expect(theme).toContain("text-rendering: optimizeLegibility;");
    expect(theme).toContain("font-kerning: normal;");
    expect(theme).toContain("font-optical-sizing: auto;");
    expect(theme).toContain('font-feature-settings: "kern" 1, "liga" 1, "calt" 1;');
    expect(theme).toContain("text-wrap: balance;");
    expect(theme).toContain("text-wrap: pretty;");
    expect(theme).not.toContain('"cv02"');
  });

  it("maps every explicit font choice to body, display, and themed chrome", () => {
    const theme = read("./theme.css");

    for (const font of ["jakarta", "outfit", "system"] as const) {
      const block = theme.match(
        new RegExp(`html\\[data-app-font="${font}"\\]\\s*\\{([^}]+)\\}`),
      )?.[1];
      expect(block, font).toBeTruthy();
      expect(block).toContain("--font-sans:");
      expect(block).toContain("--font-display: var(--font-sans);");
      expect(block).toContain("--font-chrome: var(--font-sans);");
    }
  });

  it("makes native buttons inherit only the selected interface font", () => {
    const index = read("../index.css");
    expect(index).toContain("button {\n  font-family: inherit;\n}");
    expect(index).not.toContain("button, input, select, textarea {");
  });

  it("lets Steam and Epic chrome follow explicit font choices", () => {
    for (const pack of ["steam", "epic"] as const) {
      const css = read(`./ui-styles/${pack}.css`);
      expect(css).toContain("font-family: var(--font-chrome) !important;");
      expect(css).not.toContain("font-family: var(--font-mono) !important;");
    }
  });

  it("restores only validated font ids before React boots", () => {
    const html = read("../../index.html");
    expect(html).toContain('localStorage.getItem("gamelib-app-font")');
    expect(html).toContain('font === "jakarta"');
    expect(html).toContain('document.documentElement.setAttribute("data-app-font", font)');
  });
});
