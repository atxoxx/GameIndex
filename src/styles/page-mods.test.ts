import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("mods list virtual spacers", () => {
  it("keeps spacers from being compressed by the column flex list", () => {
    const css = read("./page-mods.css");
    const block = css.match(/\.mods-virtual-spacer\s*\{([^}]+)\}/)?.[1];

    expect(block, "missing .mods-virtual-spacer").toBeTruthy();
    // Without a fixed flex basis the 600px-tall column list shrinks the spacer
    // to the viewport and later rows become unreachable.
    expect(block).toContain("flex: 0 0 auto;");
  });
});
