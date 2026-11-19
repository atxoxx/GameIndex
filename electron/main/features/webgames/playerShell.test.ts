import { describe, expect, it } from "vitest";
import { PLAYER_PARTITIONS, playerShellHtml, volumeScript } from "./playerShell";

function inlineScript(html: string): string {
  const match = /<script>([\s\S]*?)<\/script>/i.exec(html);
  return match?.[1] ?? "";
}

describe("playerShellHtml", () => {
  const html = playerShellHtml({
    title: 'Bones & Ghost <beta>',
    source: "newgrounds",
    playUrl: "https://uploads.ungrounded.net/alternate/1/2.zip/?a=1&b=2",
    pageUrl: "https://www.newgrounds.com/portal/view/1",
    volume: 0.8,
  });

  it("escapes the title and the game URL into the markup", () => {
    expect(html).toContain("Bones &amp; Ghost &lt;beta&gt;");
    expect(html).toContain(
      'src="https://uploads.ungrounded.net/alternate/1/2.zip/?a=1&amp;b=2"',
    );
    expect(html).toContain(`partition="${PLAYER_PARTITIONS.newgrounds}"`);
  });

  it("keeps the inline host script syntactically valid", () => {
    const script = inlineScript(html);
    expect(script.length).toBeGreaterThan(100);
    expect(() => new Function(script)).not.toThrow();
    // The player exposes the fixed bar controls the window relies on.
    for (const id of ["mute", "level", "full", "open", "close", "game"]) {
      expect(html).toContain(`id="${id}"`);
    }
  });

  it("embeds the volume function and seeds the stored level", () => {
    expect(html).toContain('const KEY = "gi.volume.newgrounds";');
    expect(html).toContain("volume = 0.8;");
    expect(html).toContain("executeJavaScript(volumeScript(volume))");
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
