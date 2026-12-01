import { describe, expect, it } from "vitest";
import {
  escapeMarkdownCell,
  exportCellText,
  toCsv,
  toHtmlTable,
  toMarkdownTable,
  toPlainText,
  toPrettyJson,
} from "./serialize";

const table = {
  columns: [
    { key: "name", label: "Name" },
    { key: "value", label: "Value" },
  ],
  rows: [
    { name: 'A "quoted", cell', value: 3 },
    { name: "multi\nline|pipe", value: true },
  ],
};

describe("export serializers", () => {
  it("formats primitive and object cells as text", () => {
    expect(exportCellText(null)).toBe("");
    expect(exportCellText(3)).toBe("3");
    expect(exportCellText(Number.NaN)).toBe("");
    expect(exportCellText(false)).toBe("false");
    expect(exportCellText({ a: 1 })).toBe('{"a":1}');
  });

  it("quotes every CSV cell and doubles embedded quotes", () => {
    const csv = toCsv(table);
    expect(csv.split("\r\n")[0]).toBe('"Name","Value"');
    expect(csv).toContain('"A ""quoted"", cell","3"');
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("escapes pipes and newlines inside markdown cells", () => {
    expect(escapeMarkdownCell("a|b\nc")).toBe("a\\|b c");
    const md = toMarkdownTable(table);
    expect(md.split("\n")[0]).toBe("| Name | Value |");
    expect(md).toContain('A "quoted", cell');
    expect(md).toContain("multi line\\|pipe");
  });

  it("produces a self-contained HTML document", () => {
    const html = toHtmlTable(table, "A <b>title</b>");
    expect(html).toContain("<title>A &lt;b&gt;title&lt;/b&gt;</title>");
    expect(html).toContain("<td>A &quot;quoted&quot;, cell</td>");
    expect(html).toContain("<td>true</td>");
  });

  it("pads plain-text columns to the widest cell", () => {
    const text = toPlainText(table);
    const [header, first] = text.split("\n");
    expect(header.startsWith("Name")).toBe(true);
    expect(header.indexOf("Value")).toBeGreaterThan("A \"quoted\", cell".length);
    expect(first).toContain('A "quoted", cell');
  });

  it("pretty-prints JSON with two-space indentation", () => {
    expect(toPrettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
  });
});
