import { memo, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Info,
  Lightbulb,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { useToastOptional } from "../../context/ToastContext";
import { ALL_SUBCATEGORIES } from "./docsData";

export * from "./docsData";

/** Backward-compatible group identifier type */
export type DocGroupId = "start" | "use" | "discover" | "manage" | "linux" | "master";

export interface DocSectionDef {
  id: string;
  group: DocGroupId;
  icon: LucideIcon;
}

export const DOC_GROUPS: readonly DocGroupId[] = [
  "start",
  "use",
  "discover",
  "manage",
  "linux",
  "master",
];

const CATEGORY_TO_GROUP: Record<string, DocGroupId> = {
  "getting-started": "start",
  "integrations": "start",
  "library": "use",
  "game-details": "use",
  "discovery": "discover",
  "tracking": "manage",
  "achievements": "manage",
  "downloads-storage": "manage",
  "emulators-mods": "manage",
  "linux-deck": "linux",
  "customization": "master",
  "reference": "master",
};

/**
 * Backward-compatible list of sections used by BigScreenDocsPage
 * and existing unit tests.
 */
export const DOC_SECTIONS: readonly DocSectionDef[] = ALL_SUBCATEGORIES.map((s) => ({
  id: s.id,
  group: CATEGORY_TO_GROUP[s.categoryId] || "use",
  icon: s.icon,
}));

export const DOC_SECTION_IDS: readonly string[] = DOC_SECTIONS.map((s) => s.id);

/** Human-readable reading time for an article body. */
export function docReadMinutes(body: string): number {
  const words = body.trim().split(/\s+/).length;
  return Math.max(1, Math.round(words / 180));
}

/** Approximate word count used for search and reading stats. */
export function docWordCount(body: string): number {
  return body.trim().split(/\s+/).length;
}

export interface InPageHeading {
  id: string;
  title: string;
  level: number;
}

/**
 * Unicode-safe slug: lowercase, keep letters/numbers in ANY script,
 * collapse spaces/hyphens/other punctuation to `-`, strip the rest.
 * Empty results become `section` so an id is never blank.
 */
export function slugifyHeading(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "section";
}

/**
 * Per-article slug deduper shared between heading rendering and
 * `extractHeadings` so TOC ids always match rendered ids: the first
 * occurrence keeps the bare slug, later ones get `-2`, `-3`, …
 */
export function createHeadingSlugger(): (title: string) => string {
  const seen = new Map<string, number>();
  return (title: string) => {
    const base = slugifyHeading(title);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
  };
}

/** Extract all h2 and h3 headings (incl. Step headings) from markdown text for in-page TOC */
export function extractHeadings(markdown: string): InPageHeading[] {
  const lines = markdown.split("\n");
  const headings: InPageHeading[] = [];
  const slugger = createHeadingSlugger();
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("## ")) {
      const title = trimmed.slice(3).replace(/\*\*/g, "").trim();
      headings.push({ id: slugger(title), title, level: 2 });
    } else if (trimmed.startsWith("### ")) {
      const title = trimmed.slice(4).replace(/\*\*/g, "").trim();
      headings.push({ id: slugger(title), title, level: 3 });
    }
  }
  return headings;
}

export type DocNavigate = (to: string) => void;

// Inline formatting inside prose: ![alt](src), [label](url), `code`, **bold**,
// *italic*, and keyboard-key chips.
const INLINE_RE =
  /!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|`([^`]+)`|\*\*([^*]+?)\*\*|\*([^*]+?)\*|(F\d{1,2}|Ctrl\+[A-Za-z0-9]+|Shift\+[A-Za-z0-9]+|Alt\+[A-Za-z0-9]+|Cmd\+[A-Za-z0-9]+|Meta\+[A-Za-z0-9]+|Escape|Enter|Backspace|Tab|Space|Delete|ArrowUp|ArrowDown|ArrowLeft|ArrowRight)/g;

export function renderInline(text: string, navigate?: DocNavigate): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  while ((m = INLINE_RE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined && m[2] !== undefined) {
      // Markdown image ![alt](src)
      out.push(
        <img
          src={m[2]}
          alt={m[1]}
          className="doc-image"
          loading="lazy"
          key={`img-${key++}`}
        />
      );
    } else if (m[3] !== undefined && m[4] !== undefined) {
      // Markdown link [text](url). Leading-`/` hrefs are internal app
      // routes — route them through the router when one is available.
      const href = m[4];
      const isExternal = href.startsWith("http://") || href.startsWith("https://");
      const isInternal = href.startsWith("/");
      out.push(
        <a
          href={href}
          key={`a-${key++}`}
          className="doc-link"
          target={isExternal ? "_blank" : undefined}
          rel={isExternal ? "noopener noreferrer" : undefined}
          onClick={
            isInternal && navigate
              ? (e) => {
                  e.preventDefault();
                  navigate(href);
                }
              : undefined
          }
        >
          {m[3]}
        </a>
      );
    } else if (m[5] !== undefined) {
      // Code `code`
      out.push(
        <code className="doc-code" key={`c-${key++}`}>
          {m[5]}
        </code>
      );
    } else if (m[6] !== undefined) {
      // **bold**
      out.push(<strong key={`b-${key++}`}>{m[6]}</strong>);
    } else if (m[7] !== undefined) {
      // *italic*
      out.push(<em key={`i-${key++}`}>{m[7]}</em>);
    } else if (m[8] !== undefined) {
      // Keyboard shortcut chip
      out.push(
        <kbd className="doc-kbd" key={`k-${key++}`}>
          {m[8]}
        </kbd>
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface BulletItem {
  text: string;
  children: BulletItem[];
}

function renderBulletItems(items: BulletItem[], navigate?: DocNavigate): ReactNode {
  return items.map((it, i) => (
    <li key={i} className="doc-bullet-item">
      <span className="doc-bullet-marker" aria-hidden />
      <div className="doc-bullet-content">
        {renderInline(it.text, navigate)}
        {it.children.length > 0 && (
          <ul className="docs-bullets docs-bullets--nested">
            {renderBulletItems(it.children, navigate)}
          </ul>
        )}
      </div>
    </li>
  ));
}

function CodeSnippet({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const { t } = useLanguage();
  const toast = useToastOptional();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast?.showToast(t("sidebar.copyFailed"), "error");
    }
  };

  return (
    <div className="doc-code-block">
      <button
        type="button"
        className="doc-code-copy"
        onClick={() => void handleCopy()}
        aria-label={copied ? t("common.copied") : t("common.copy")}
        title={copied ? t("common.copied") : t("common.copy")}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        <span>{copied ? t("common.copied") : t("common.copy")}</span>
      </button>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

const CALLOUT_LABELS: Record<"note" | "tip" | "warning" | "pro", string> = {
  note: "Note",
  tip: "Tip",
  warning: "Warning",
  pro: "Pro Tip",
};

/**
 * Pure parser: render a docs body string into structured block nodes.
 * Memo-friendly — callers should memoize on (body, locale, navigate).
 */
export function renderDocBody(text: string, navigate?: DocNavigate): ReactNode {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  const slugger = createHeadingSlugger();
  let para: string[] = [];
  let quote: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inTable = false;
  let tableRows: string[][] = [];
  let rootItems: BulletItem[] = [];
  let stack: { level: number; items: BulletItem[] }[] = [
    { level: -1, items: rootItems },
  ];
  let orderedItems: string[] = [];
  let orderedStart = 1;

  const flushPara = () => {
    if (para.length) {
      blocks.push(
        <p className="docs-paragraph" key={`p-${blocks.length}`}>
          {renderInline(para.join(" "), navigate)}
        </p>
      );
      para = [];
    }
  };

  const flushQuote = () => {
    if (quote.length) {
      const fullText = quote.join(" ");
      let type: "note" | "tip" | "warning" | "pro" = "tip";
      let Icon = Lightbulb;
      let cleanText = fullText;

      if (fullText.startsWith("[!NOTE]") || fullText.startsWith("**Note:**")) {
        type = "note";
        Icon = Info;
        cleanText = fullText.replace(/^(\[!NOTE\]|\*\*Note:\*\*)\s*/, "");
      } else if (fullText.startsWith("[!TIP]") || fullText.startsWith("**Tip:**")) {
        type = "tip";
        Icon = Lightbulb;
        cleanText = fullText.replace(/^(\[!TIP\]|\*\*Tip:\*\*)\s*/, "");
      } else if (
        fullText.startsWith("[!WARNING]") ||
        fullText.startsWith("[!IMPORTANT]") ||
        fullText.startsWith("**Warning:**") ||
        fullText.startsWith("**Important:**")
      ) {
        type = "warning";
        Icon = AlertTriangle;
        cleanText = fullText.replace(
          /^(\[!WARNING\]|\[!IMPORTANT\]|\*\*Warning:\*\*|\*\*Important:\*\*)\s*/,
          ""
        );
      } else if (fullText.startsWith("[!PRO TIP]") || fullText.startsWith("**Pro Tip:**")) {
        type = "pro";
        Icon = Zap;
        cleanText = fullText.replace(/^(\[!PRO TIP\]|\*\*Pro Tip:\*\*)\s*/, "");
      }

      blocks.push(
        <div className={`docs-callout docs-callout--${type}`} key={`q-${blocks.length}`}>
          <span className="docs-callout__icon" aria-hidden>
            <Icon />
          </span>
          <div className="docs-callout__text">
            <span className="docs-callout__label">{CALLOUT_LABELS[type]}</span>
            <span className="sr-only">{`${type} callout: `}</span>
            {renderInline(cleanText, navigate)}
          </div>
        </div>
      );
      quote = [];
    }
  };

  const flushList = () => {
    if (rootItems.length) {
      blocks.push(
        <ul className="docs-bullets" key={`ul-${blocks.length}`}>
          {renderBulletItems(rootItems, navigate)}
        </ul>
      );
      rootItems = [];
      stack = [{ level: -1, items: rootItems }];
    }
  };

  const flushOrdered = () => {
    if (orderedItems.length) {
      blocks.push(
        <ol className="docs-ordered" start={orderedStart} key={`ol-${blocks.length}`}>
          {orderedItems.map((itemText, i) => (
            <li key={i} className="doc-ordered-item">
              {renderInline(itemText, navigate)}
            </li>
          ))}
        </ol>
      );
      orderedItems = [];
    }
  };

  const flushTable = () => {
    if (tableRows.length > 0) {
      const [headerRow, ...bodyRows] = tableRows.filter(
        (row) => !row.every((cell) => /^:?-+:?$/.test(cell.trim()))
      );

      blocks.push(
        <div className="doc-table-wrapper" key={`tbl-${blocks.length}`}>
          <table className="doc-table">
            {headerRow && (
              <thead>
                <tr>
                  {headerRow.map((cell, ci) => (
                    <th key={ci} scope="col">{renderInline(cell.trim(), navigate)}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInline(cell.trim(), navigate)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      tableRows = [];
      inTable = false;
    }
  };

  const flushAll = () => {
    flushPara();
    flushList();
    flushOrdered();
    flushQuote();
    flushTable();
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // Code block fences
    if (trimmed.startsWith("```")) {
      if (inCode) {
        blocks.push(
          <CodeSnippet code={codeLines.join("\n")} key={`code-${blocks.length}`} />
        );
        codeLines = [];
        inCode = false;
      } else {
        flushAll();
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(raw);
      continue;
    }

    // Markdown tables (| col 1 | col 2 |)
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      flushPara();
      flushList();
      flushOrdered();
      flushQuote();
      inTable = true;
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      tableRows.push(cells);
      continue;
    } else if (inTable) {
      flushTable();
    }

    if (trimmed === "") {
      flushAll();
      continue;
    }

    // ## Heading 2
    if (trimmed.startsWith("## ")) {
      flushAll();
      const title = trimmed.slice(3);
      const id = slugger(title.replace(/\*\*/g, "").trim());
      blocks.push(
        <h2 className="docs-subhead docs-subhead--h2" id={id} key={`h2-${blocks.length}`}>
          {renderInline(title, navigate)}
        </h2>
      );
      continue;
    }

    // ### Heading 3 or Step
    if (trimmed.startsWith("### ")) {
      flushAll();
      const content = trimmed.slice(4);
      const cleanContent = content.replace(/\*\*/g, "").trim();
      const id = slugger(cleanContent);
      const stepMatch = /^Step\s+(\d+)[:\s]+(.*)$/i.exec(content);

      if (stepMatch) {
        blocks.push(
          <div className="docs-step-header" key={`step-${blocks.length}`}>
            <span className="docs-step-badge">Step {stepMatch[1]}</span>
            <h3 className="docs-step-title" id={id}>{renderInline(stepMatch[2], navigate)}</h3>
          </div>
        );
      } else {
        blocks.push(
          <h3 className="docs-subhead docs-subhead--h3" id={id} key={`h3-${blocks.length}`}>
            {renderInline(content, navigate)}
          </h3>
        );
      }
      continue;
    }

    // Blockquotes & Callouts
    if (trimmed.startsWith("> ")) {
      flushPara();
      flushList();
      flushOrdered();
      quote.push(trimmed.slice(2));
      continue;
    }

    // Ordered list items (1. …) — preserve the start number.
    const om = /^(\d+)\.\s+(.*)$/.exec(trimmed);
    if (om) {
      flushPara();
      flushList();
      flushQuote();
      if (!orderedItems.length) orderedStart = parseInt(om[1], 10) || 1;
      orderedItems.push(om[2]);
      continue;
    }

    // Bullet items (- or *)
    const bm = /^[-*]\s+(.*)$/.exec(trimmed);
    if (bm) {
      flushPara();
      flushOrdered();
      flushQuote();
      const indent = raw.length - raw.replace(/^\s+/, "").length;
      const level = Math.floor(indent / 2);
      const item: BulletItem = { text: bm[1], children: [] };
      while (stack.length > 1 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack[stack.length - 1].items.push(item);
      stack.push({ level, items: item.children });
      continue;
    }

    flushList();
    flushOrdered();
    para.push(trimmed);
  }

  flushAll();

  return <>{blocks}</>;
}

/** Alias kept for memo-friendly call sites. */
export const parseDocBody = renderDocBody;

interface DocBodyProps {
  text: string;
  /** Locale key for the memo — re-parses only when (text, locale) change. */
  locale?: string;
  /** Router navigate for leading-`/` internal links (omit outside a Router). */
  navigate?: DocNavigate;
}

/**
 * Memoized body renderer: the parse is memoized on (text, locale) so
 * scroll-spy re-renders in the parent do not re-parse the article.
 */
export const DocBody = memo(function DocBody({ text, locale, navigate }: DocBodyProps) {
  const nodes = useMemo(
    () => renderDocBody(text, navigate),
    // `locale` is part of the memo key even though it isn't read directly:
    // translated text changes with it, and callers may pass the same string.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, locale, navigate],
  );
  return <>{nodes}</>;
});
