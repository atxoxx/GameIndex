#!/usr/bin/env node
/**
 * Bundle gate for CI. Fails the build when the emitted JS regresses past the
 * budgets below, or when the startup composition re-acquires a chunk that is
 * only supposed to load on demand. Run after `npm run build` (needs the
 * renderer output).
 *
 * Budgets are in raw bytes and deliberately carry headroom so the gate
 * catches regressions rather than normal churn. Only the base locale
 * dictionaries are measured here; the in-app guide strings (`docs.*`) ship
 * as separate on-demand packs and are not part of the language switch cost.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// `npm run build:web` emits dist/, the Electron build emits out/renderer/.
const distAssets = join(root, "dist", "assets");
const electronAssets = join(root, "out", "renderer", "assets");
const assetsDir = existsSync(electronAssets) ? electronAssets : distAssets;
const htmlPath = existsSync(join(root, "out", "renderer", "index.html"))
  ? join(root, "out", "renderer", "index.html")
  : join(root, "dist", "index.html");

// Budgets are ~15% above the measured 2026-12 build in out/renderer/assets:
// first-paint 1,095,997 B raw (index stub 9,826 + App 210,991 + largest
// shared persistedJson 682,876 + react-vendor 192,304) / 312,875 B gzip;
// total JS 11,477,989 B raw / 3,226,105 B gzip (per-file gzip summed);
// total CSS 3,753,199 B; largest locale ru 867,118 B. The gate catches a
// lost lazy-split or an accidental eager import, not normal churn, so keep
// the ~15% headroom rather than recalibrating on every growth batch.
const BUDGETS = {
  firstPaint: 1_260_000,
  firstPaintGzip: 360_000,
  // ru is the largest base dictionary (2-byte Cyrillic UTF-8; next is fr).
  locale: 1_000_000,
  total: 13_200_000,
  totalGzip: 3_710_000,
  css: 4_320_000,
};

const LOCALE_PREFIXES = ["de-", "fr-", "es-", "ru-", "zh-CN-", "en-"];

/**
 * Chunks that must never be linked from the startup HTML. They are split on
 * purpose (Big Screen, media/canvas/crypto libraries, locale and guide packs,
 * launch-only MO2 helpers) and a `modulepreload` or entry `script` pointing at
 * one of them means their split was undone and they now download/parse before
 * the shell can paint.
 */
export const STARTUP_FORBIDDEN_CHUNKS = [
  { label: "Big Screen layout", test: (href) => /\/bigscreen[^/]*\.js$/i.test(href) },
  { label: "html2canvas", test: (href) => /\/html2canvas[^/]*\.js$/i.test(href) },
  { label: "hls.js", test: (href) => /\/hls[^/]*\.js$/i.test(href) },
  { label: "nostr stack", test: (href) => /\/nostr[^/]*\.js$/i.test(href) },
  { label: "qrcode", test: (href) => /\/qrcode[^/]*\.js$/i.test(href) },
  {
    label: "base locale dictionary",
    test: (href) => /\/(?:de|fr|es|ru|zh-CN)-[^/]*\.js$/i.test(href),
  },
  {
    label: "docs locale pack",
    test: (href) => /\/docs(?:En|De|Fr|Es|Ru|ZhCN)-[^/]*\.js$/i.test(href),
  },
  {
    label: "launch-only resize handles",
    test: (href) => /\/ResizeHandles-[^/]*\.js$/i.test(href),
  },
  {
    label: "detail page stylesheet",
    test: (href) => /\/game-page[^/]*\.css$/i.test(href),
  },
  {
    label: "CrackWatch stylesheet",
    test: (href) => /\/crackwatch[^/]*\.css$/i.test(href),
  },
];

/**
 * Chunks whose separation is a startup contract. A static import can be
 * merged into an existing chunk, leaving no HTML reference for the forbidden
 * check to catch, so the real build must also prove each chunk still exists.
 */
export const ON_DEMAND_CHUNKS = [
  { label: "Big Screen layout", test: (file) => /^BigScreenLayout-[^/]*\.js$/i.test(file) },
  { label: "html2canvas", test: (file) => /^html2canvas-[^/]*\.js$/i.test(file) },
  { label: "hls.js", test: (file) => /^hls-[^/]*\.js$/i.test(file) },
  { label: "nostr stack", test: (file) => /^nostr-[^/]*\.js$/i.test(file) },
  { label: "qrcode", test: (file) => /^qrcode-[^/]*\.js$/i.test(file) },
  {
    label: "base locale dictionary",
    test: (file) => /^(?:de|fr|es|ru|zh-CN)-[^/]*\.js$/i.test(file),
  },
  {
    label: "docs locale pack",
    test: (file) => /^docs(?:En|De|Fr|Es|Ru|ZhCN)-[^/]*\.js$/i.test(file),
  },
  {
    label: "launch-only resize handles",
    test: (file) => /^ResizeHandles-[^/]*\.js$/i.test(file),
  },
  {
    label: "launch-only MO2 storage",
    test: (file) => /^mo2Storage-[^/]*\.js$/i.test(file),
  },
  {
    label: "launch-only MO2 selection",
    test: (file) => /^mo2Selection-[^/]*\.js$/i.test(file),
  },
  {
    label: "detail page stylesheet",
    test: (file) => /^game-page-[^/]*\.css$/i.test(file),
  },
  {
    label: "CrackWatch/ProtonDB stylesheet",
    test: (file) => /^crackwatch-[^/]*\.css$/i.test(file),
  },
];

/**
 * Collect every script/preload asset the browser will fetch before the app
 * shell renders. Dynamic-import map entries are intentionally not part of the
 * HTML, so this mirrors the real startup fetch set.
 */
export function extractStartupAssets(html) {
  const assets = [];
  const scriptRe = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  for (const match of html.matchAll(scriptRe)) {
    assets.push({ kind: "script", href: match[1] });
  }
  const linkRe = /<link\b[^>]*>/gi;
  for (const match of html.matchAll(linkRe)) {
    const tag = match[0];
    const rel = tag.match(/\brel\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    if (/\bmodulepreload\b/i.test(rel)) {
      assets.push({ kind: "modulepreload", href });
    } else if (/\bstylesheet\b/i.test(rel)) {
      // Stylesheets are startup assets too: a route/detail CSS link here
      // means that split was lost even though the JS stayed lazy.
      assets.push({ kind: "stylesheet", href });
    }
  }
  return assets;
}

/** Return human-readable violations for the given startup HTML string. */
export function findStartupCompositionViolations(
  html,
  forbidden = STARTUP_FORBIDDEN_CHUNKS,
) {
  const violations = [];
  for (const { kind, href } of extractStartupAssets(html)) {
    for (const rule of forbidden) {
      if (rule.test(href)) {
        violations.push(
          `startup HTML ${kind} references ${href} (${rule.label} is on-demand)`,
        );
      }
    }
  }
  return violations;
}

/** Return human-readable missing-chunk errors for the emitted asset list. */
export function findMissingOnDemandChunks(
  files,
  required = ON_DEMAND_CHUNKS,
) {
  return required
    .filter((rule) => !files.some((file) => rule.test(file)))
    .map((rule) => `on-demand chunk missing: ${rule.label} was merged or removed`);
}

function main() {
  let assetFiles;
  let entries;
  try {
    assetFiles = readdirSync(assetsDir);
    entries = assetFiles.filter((f) => f.endsWith(".js"));
  } catch {
    console.error("check-bundle: dist/assets not found — run `npm run build` first.");
    process.exit(1);
  }

  const sizeOf = (f) => statSync(join(assetsDir, f)).size;
  const gzipSizeOf = (f) => gzipSync(readFileSync(join(assetsDir, f))).length;
  const largestOf = (files) =>
    files.reduce((best, f) => (sizeOf(f) > sizeOf(best) ? f : best), files[0]);

  // First-paint set, classified by filename at runtime: the index stub,
  // the App chunk, the largest shared chunk (persistedJson, falling back
  // to the largest remaining JS chunk), and the react-vendor chunk.
  const entryFiles = entries.filter((f) => /^index-.*\.js$/.test(f));
  const appFiles = entries.filter((f) => /^App-.*\.js$/.test(f));
  const vendorFiles = entries.filter((f) => /^react-vendor-.*\.js$/.test(f));
  const persistedFiles = entries.filter((f) => /^persistedJson-.*\.js$/.test(f));
  const localeFiles = entries.filter((f) => LOCALE_PREFIXES.some((p) => f.startsWith(p)));
  const sharedFile = persistedFiles.length
    ? largestOf(persistedFiles)
    : largestOf(
        entries.filter(
          (f) =>
            !entryFiles.includes(f) &&
            !appFiles.includes(f) &&
            !vendorFiles.includes(f) &&
            !localeFiles.includes(f) &&
            !/^docs/.test(f),
        ),
      );
  const firstPaintFiles = [
    ...entryFiles.map((f) => f),
    ...(appFiles.length ? [largestOf(appFiles)] : []),
    sharedFile,
    ...(vendorFiles.length ? [largestOf(vendorFiles)] : []),
  ].filter(Boolean);
  // The index entry is a stub; if several index-*.js chunks exist, only
  // the largest is the startup stub.
  const stubFile = entryFiles.length ? largestOf(entryFiles) : null;
  const firstPaintSet = [...new Set([stubFile, ...firstPaintFiles])].filter(Boolean);
  const firstPaint = firstPaintSet.reduce((s, f) => s + sizeOf(f), 0);
  const firstPaintGzip = firstPaintSet.reduce((s, f) => s + gzipSizeOf(f), 0);

  const localeMax = Math.max(0, ...localeFiles.map(sizeOf));
  const localeSizes = LOCALE_PREFIXES.map((p) => {
    const f = localeFiles.find((x) => x.startsWith(p));
    return `${p.replace(/-$/, "")}: ${f ? sizeOf(f).toLocaleString() : "bundled in first-paint"}`;
  }).join(", ");

  const total = entries.reduce((sum, f) => sum + sizeOf(f), 0);
  const totalGzip = entries.reduce((sum, f) => sum + gzipSizeOf(f), 0);
  const cssFiles = assetFiles.filter((f) => f.endsWith(".css"));
  const cssTotal = cssFiles.reduce((sum, f) => sum + sizeOf(f), 0);

  const failures = [];
  if (firstPaint > BUDGETS.firstPaint) {
    failures.push(`first-paint JS ${firstPaint.toLocaleString()} B exceeds ${BUDGETS.firstPaint.toLocaleString()} B (${firstPaintSet.join(", ")})`);
  }
  if (firstPaintGzip > BUDGETS.firstPaintGzip) {
    failures.push(`first-paint gzip ${firstPaintGzip.toLocaleString()} B exceeds ${BUDGETS.firstPaintGzip.toLocaleString()} B`);
  }
  if (localeMax > BUDGETS.locale) {
    failures.push(`largest locale chunk ${localeMax.toLocaleString()} B exceeds ${BUDGETS.locale.toLocaleString()} B`);
  }
  if (total > BUDGETS.total) {
    failures.push(`total JS ${total.toLocaleString()} B exceeds ${BUDGETS.total.toLocaleString()} B`);
  }
  if (totalGzip > BUDGETS.totalGzip) {
    failures.push(`total JS gzip ${totalGzip.toLocaleString()} B exceeds ${BUDGETS.totalGzip.toLocaleString()} B`);
  }
  if (cssTotal > BUDGETS.css) {
    failures.push(`total CSS ${cssTotal.toLocaleString()} B exceeds ${BUDGETS.css.toLocaleString()} B`);
  }
  failures.push(...findMissingOnDemandChunks(assetFiles));

  let html = "";
  try {
    html = readFileSync(htmlPath, "utf8");
  } catch {
    failures.push(
      `startup HTML not found at ${htmlPath} — run \`npm run build\` first.`,
    );
  }
  if (html) failures.push(...findStartupCompositionViolations(html));

  console.log(
    `check-bundle: first-paint ${firstPaint.toLocaleString()} B (${firstPaintGzip.toLocaleString()} B gzip) [${firstPaintSet.join(", ")}], ` +
      `total JS ${total.toLocaleString()} B (${totalGzip.toLocaleString()} B gzip), total CSS ${cssTotal.toLocaleString()} B, ` +
      `locales [${localeSizes}]`,
  );

  if (failures.length > 0) {
    console.error("check-bundle FAILED:");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log("check-bundle OK");
}

const invokedDirectly =
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) main();
