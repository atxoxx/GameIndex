import { describe, it, expect } from "vitest";
import { sanitizeNewsHtml, sanitizeRichHtml } from "./sanitizeHtml";

describe("sanitizeRichHtml", () => {
  it("keeps allowlisted markup and safe links", () => {
    const html =
      '<p>Hello <strong>world</strong> <a href="https://example.com/x">link</a></p>' +
      '<img src="https://cdn.example.com/a.png" alt="shot" />';
    const clean = sanitizeRichHtml(html);

    expect(clean).toContain("<p>");
    expect(clean).toContain("<strong>world</strong>");
    expect(clean).toContain('href="https://example.com/x"');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain('src="https://cdn.example.com/a.png"');
    expect(clean).toContain('alt="shot"');
  });

  it("removes blocked elements with their content", () => {
    expect(
      sanitizeRichHtml(
        "<p>ok</p><script>alert(1)</script><style>p{color:red}</style>" +
          '<iframe src="https://evil.example"></iframe>',
      ),
    ).toBe("<p>ok</p>");
  });

  it("drops event handlers, style, class and id attributes", () => {
    const clean = sanitizeRichHtml(
      '<p class="x" id="y" style="color:red" onclick="alert(1)">text</p>' +
        '<img src="https://cdn.example.com/a.png" onerror="alert(1)" />',
    );
    for (const attr of ["onclick", "onerror", "style=", "class=", "id="]) {
      expect(clean).not.toContain(attr);
    }
  });

  it("rejects non-http(s) URLs but keeps the anchor text", () => {
    expect(sanitizeRichHtml('<a href="javascript:alert(1)">click</a>')).toBe(
      '<a rel="noopener noreferrer">click</a>',
    );
    expect(sanitizeRichHtml('<a href="/relative">click</a>')).not.toContain("href");
  });

  it("drops images without a usable src", () => {
    expect(sanitizeRichHtml('<img src="javascript:alert(1)" />')).toBe("");
    expect(sanitizeRichHtml("<img />")).toBe("");
  });

  it("adds trusted lazy loading and async decoding to every rich-text image", () => {
    const clean = sanitizeRichHtml(
      '<p><img src="https://cdn.example.com/a.png" alt="shot" loading="eager" decoding="sync"></p>',
    );
    expect(clean).toBe(
      '<p><img src="https://cdn.example.com/a.png" alt="shot" loading="lazy" decoding="async"></p>',
    );
    // Caller-supplied loading/decoding values are stripped and replaced, so a
    // feed cannot force eager decoding of every inline screenshot.
    expect(clean).not.toContain('loading="eager"');
    expect(clean).not.toContain('decoding="sync"');
  });

  it("never throws on malformed input and escapes stray angle brackets", () => {
    expect(() => sanitizeRichHtml("<p><b>unclosed <a href='x'>")).not.toThrow();
    expect(() => sanitizeRichHtml("<<<>>>")).not.toThrow();
    expect(sanitizeRichHtml("5 < 10 and 20 > 3")).toContain("5 &lt; 10");
  });

  it("drops unknown tags but keeps their text", () => {
    expect(sanitizeRichHtml("<custom>kept</custom>")).toBe("kept");
  });

  it("handles empty input", () => {
    expect(sanitizeRichHtml("")).toBe("");
  });

  it("exposes sanitizeNewsHtml as a backward-compatible alias", () => {
    expect(sanitizeNewsHtml).toBe(sanitizeRichHtml);
  });
});
