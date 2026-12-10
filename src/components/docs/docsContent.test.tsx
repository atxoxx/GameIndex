import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  DOC_CATEGORIES,
  ALL_SUBCATEGORIES,
  DOC_GROUPS,
  DOC_SECTIONS,
  DocBody,
  docReadMinutes,
  docWordCount,
  extractHeadings,
  slugifyHeading,
} from "./docsContent";

describe("docsContent", () => {
  it("defines 12 structured categories with unique subcategories", () => {
    expect(DOC_CATEGORIES.length).toBe(12);
    const catIds = DOC_CATEGORIES.map((c) => c.id);
    expect(new Set(catIds).size).toBe(catIds.length);

    const subIds = ALL_SUBCATEGORIES.map((s) => s.id);
    expect(new Set(subIds).size).toBe(subIds.length);
    expect(ALL_SUBCATEGORIES.length).toBeGreaterThanOrEqual(36);

    for (const cat of DOC_CATEGORIES) {
      expect(cat.title).toBeTruthy();
      expect(cat.description).toBeTruthy();
      expect(cat.icon).toBeTruthy();
      expect(cat.subcategories.length).toBeGreaterThan(0);
    }
  });

  it("assigns every section a known group with unique ids for backward compatibility", () => {
    const ids = DOC_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of DOC_SECTIONS) {
      expect(DOC_GROUPS).toContain(section.group);
      expect(section.icon).toBeTruthy();
    }
  });

  it("renders paragraphs, subheads, bullets and nested bullets", () => {
    render(
      <DocBody
        text={"Intro paragraph.\n\n## A heading\n### Subheading\n- First item\n  - Nested item\n- Second item"}
      />
    );
    expect(screen.getByText("Intro paragraph.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "A heading" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Subheading" })).toBeInTheDocument();
    expect(screen.getByText("First item")).toBeInTheDocument();
    expect(screen.getByText("Nested item")).toBeInTheDocument();
    expect(screen.getByText("Second item")).toBeInTheDocument();
  });

  it("renders step headers when formatted with Step N", () => {
    render(
      <DocBody
        text={"### Step 1: Connect Account\nFollow the instructions."}
      />
    );
    expect(screen.getByText("Step 1")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Connect Account" })).toBeInTheDocument();
  });

  it("renders callouts, code, keyboard chips and external links", () => {
    render(
      <DocBody
        text={"> **Tip:** press `Ctrl+K` at [the docs](https://example.com) or hit F11."}
      />
    );
    const link = screen.getByRole("link", { name: "the docs" });
    expect(link).toHaveAttribute("href", "https://example.com");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Ctrl+K").tagName).toBe("CODE");
    expect(screen.getByText("F11").tagName).toBe("KBD");
  });

  it("extracts headings from markdown for in-page TOC", () => {
    const md = "## Introduction\nSome text\n### Step 1: Setup\nMore text\n## Details";
    const headings = extractHeadings(md);
    expect(headings).toEqual([
      { id: "introduction", title: "Introduction", level: 2 },
      { id: "step-1-setup", title: "Step 1: Setup", level: 3 },
      { id: "details", title: "Details", level: 2 },
    ]);
  });

  it("renders ordered lists as <ol> preserving the start number", () => {
    const { container } = render(
      <DocBody text={"3. Third step with **bold**\n4. Fourth step"} />
    );
    const ol = container.querySelector("ol.docs-ordered");
    expect(ol).not.toBeNull();
    expect(ol!.getAttribute("start")).toBe("3");
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(ol!.querySelectorAll("li")).toHaveLength(2);
  });

  it("gives step headings a slug id matching the TOC extraction", () => {
    render(<DocBody text={"### Step 2: Verify Setup\nBody text."} />);
    const heading = screen.getByRole("heading", { level: 3, name: "Verify Setup" });
    expect(heading.id).toBe("step-2-verify-setup");
    expect(extractHeadings("### Step 2: Verify Setup")[0].id).toBe(heading.id);
  });

  it("dedupes duplicate heading slugs with numeric suffixes", () => {
    const headings = extractHeadings("## Details\ntext\n## Details\nmore\n## Details");
    expect(headings.map((h) => h.id)).toEqual(["details", "details-2", "details-3"]);

    const { container } = render(<DocBody text={"## Repeat\nx\n## Repeat"} />);
    const ids = Array.from(container.querySelectorAll("h2")).map((h) => h.id);
    expect(ids).toEqual(["repeat", "repeat-2"]);
  });

  it("slugifies non-Latin headings without emptying them", () => {
    expect(slugifyHeading("Привет мир")).toBe("привет-мир");
    expect(slugifyHeading("こんにちは 世界")).toBe("こんにちは-世界");
    expect(slugifyHeading("!!!")).toBe("section");
    expect(slugifyHeading("")).toBe("section");
  });

  it("routes internal links through the router navigate callback", () => {
    const navigate = vi.fn();
    render(
      <DocBody
        text={"See [Settings](/settings/general?section=general-updates) now."}
        navigate={navigate}
      />
    );
    const link = screen.getByRole("link", { name: "Settings" });
    expect(link).toHaveAttribute("href", "/settings/general?section=general-updates");
    expect(link).not.toHaveAttribute("target");
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledWith("/settings/general?section=general-updates");
  });

  it("renders markdown images with their alt text", () => {
    render(<DocBody text={"![Dashboard screenshot](/assets/dash.png)"} />);
    const img = screen.getByRole("img", { name: "Dashboard screenshot" });
    expect(img).toHaveAttribute("src", "/assets/dash.png");
  });

  it("shows a visible label on callouts", () => {
    render(<DocBody text={"> **Warning:** this can delete data."} />);
    expect(screen.getByText("Warning")).toBeInTheDocument();
    expect(screen.getByText(/this can delete data/)).toBeInTheDocument();
  });

  it("estimates reading time with a one-minute floor", () => {
    expect(docReadMinutes("short text")).toBe(1);
    expect(docWordCount("one two three")).toBe(3);
    const longBody = Array.from({ length: 400 }, () => "word").join(" ");
    expect(docReadMinutes(longBody)).toBe(2);
  });
});
