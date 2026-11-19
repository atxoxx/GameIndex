import { describe, expect, it } from "vitest";
import { volumeScript, playerShellHtml } from "./playerShell";

function inlineScript(html: string): string {
  const match = /<script>([\s\S]*?)<\/script>/i.exec(html);
  return match?.[1] ?? "";
}

describe("playerShellHtml", () => {
  const html = playerShellHtml();

  it("renders the fixed control bar and an empty webview stage", () => {
    for (const id of ["mute", "level", "full", "open", "close", "stage", "loading"]) {
      expect(html).toContain(`id="${id}"`);
    }
    // The webview is created by the script so its partition is set before attach.
    expect(html).not.toContain("<webview");
  });

  it("keeps the inline host script syntactically valid", () => {
    const script = inlineScript(html);
    expect(script.length).toBeGreaterThan(100);
    expect(() => new Function(script)).not.toThrow();
    expect(html).toContain('document.createElement("webview")');
    expect(html).toContain("executeJavaScript(volumeScript(volume))");
  });

  it("no longer reads storage unguarded inside a data URL", () => {
    const script = inlineScript(html);
    // Every localStorage access sits inside a try/catch: a throw used to abort
    // the whole script before any handler was bound.
    const accesses = script.match(/localStorage\.(getItem|setItem)/g) ?? [];
    expect(accesses.length).toBe(2);
    expect(script).toMatch(/try\s*\{[^}]*localStorage\.getItem/);
    expect(script).toMatch(/try\s*\{\s*localStorage\.setItem/);
  });
});

describe("volumeScript", () => {
  it("produces valid, idempotent page code", () => {
    const script = volumeScript(0.35);
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain("const LEVEL = 0.35;");
    expect(script).toContain("AudioNode.prototype.connect");
    expect(script).toContain('"__giPlayerHooked"');
  });
});
