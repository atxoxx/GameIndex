import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const requireFromTest = createRequire(import.meta.url);
const { JSDOM } = requireFromTest("jsdom") as {
  JSDOM: new (html: string) => { window: Window & { close: () => void } };
};

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const perfCss = read("./perf.css");
const UI_STYLES = ["classic", "materialyou", "steam", "epic", "modern", "liquidglass"];

/** Class/attribute/pseudo-class count for the simple selectors in UI packs. */
function classSpecificity(selector: string): number {
  const withoutFunctionalPseudos = selector
    .replace(/::[\w-]+/g, "")
    // :not()/:is()/:has() contribute their argument, not an extra class.
    .replace(/:(?:not|is|has)\(/g, "");
  return (withoutFunctionalPseudos.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length;
}

function blurSelectorSpecificities(css: string): number[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = withoutComments.match(/[^{}]+\{[^{}]*backdrop-filter\s*:[^{}]*\}/g) ?? [];
  return rules.flatMap((rule) =>
    rule
      .slice(0, rule.indexOf("{"))
      .split(",")
      .map((selector) => classSpecificity(selector.trim())),
  );
}

describe("large-surface blur override", () => {
  it("uses root specificity instead of relying on stylesheet order", () => {
    expect(perfCss).toContain(":root:root:root :is(");
    expect(perfCss).toContain(".studio-preview .studio-detail-card");
    expect(perfCss).toMatch(/backdrop-filter:\s*none !important/);
    expect(perfCss).toMatch(/-webkit-backdrop-filter:\s*none !important/);
  });

  it.each(UI_STYLES)("outranks every backdrop-filter selector in the %s pack", (uiStyle) => {
    const pack = read(`./ui-styles/${uiStyle}.css`);
    expect(pack).toContain(`[data-ui-style="${uiStyle}"]`);

    // A pack may ship no backdrop-filter at all (the rebuilt style packs
    // don't), so only the selectors that exist have to stay below the
    // override. Three :root pseudo-classes plus the least-specific .class
    // target in :is() give (0,4,0); the compound studio selector is higher.
    const specificities = blurSelectorSpecificities(pack);
    for (const specificity of specificities) {
      expect(specificity).toBeLessThan(4);
    }
  });

  it.each(UI_STYLES)("computes no large-surface blur after the %s pack", (uiStyle) => {
    const pack = read(`./ui-styles/${uiStyle}.css`);
    const dom = new JSDOM(
      `<html data-ui-style="${uiStyle}"><head><style>${pack}</style><style>${perfCss}</style></head><body><header class="topnav"></header><aside class="sidebar"></aside><div class="app-main"></div></body></html>`,
    );
    for (const selector of [".topnav", ".sidebar", ".app-main"]) {
      const element = dom.window.document.querySelector(selector)!;
      expect(dom.window.getComputedStyle(element).backdropFilter).toBe("none");
    }
    dom.window.close();
  });
});
