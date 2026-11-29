#!/usr/bin/env node
/**
 * Builds the optional interface typefaces.
 *
 * Google Fonts is only used at build time: this script fetches the css2
 * stylesheet for each family, downloads the woff2 subsets into public/fonts,
 * and emits two generated artifacts:
 *
 *   src/styles/app-fonts.css      @font-face blocks + html[data-app-font] rules
 *   src/context/appFonts.generated.ts   registry consumed by ThemeContext
 *
 * Shipping the files keeps the app identical offline and avoids a network
 * round-trip on every launch (the same reason fonts.css is self-hosted).
 * Re-run after editing FAMILIES: `npm run build:app-fonts`.
 */

import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const FONT_DIR = join(ROOT, "public", "fonts");
const CSS_OUT = join(ROOT, "src", "styles", "app-fonts.css");
const TS_OUT = join(ROOT, "src", "context", "appFonts.generated.ts");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

/** Subsets worth shipping: the app's UI languages plus Latin accents. */
const KEEP_SUBSETS = new Set(["latin", "latin-ext", "cyrillic", "cyrillic-ext"]);

/** Weights the shell actually asks for (400 body → 700/800 headings). */
const STATIC_WEIGHTS = [400, 500, 600, 700];
const WEIGHT_RANGE = "400..800";
const FALLBACK = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;

/**
 * The offered families. `id` is persisted in localStorage, so never rename it.
 * Keep categories in sync with settings.font.category.* i18n keys.
 */
const FAMILIES = [
  // UI workhorses
  { id: "inter", family: "Inter", category: "ui", mostPopular: true },
  { id: "geist", family: "Geist", category: "ui", popular: true },
  { id: "roboto", family: "Roboto", category: "ui", popular: true },
  { id: "opensans", family: "Open Sans", category: "ui", popular: true },
  { id: "sourcesans3", family: "Source Sans 3", category: "ui" },
  { id: "lato", family: "Lato", category: "ui" },
  { id: "worksans", family: "Work Sans", category: "ui" },
  { id: "barlow", family: "Barlow", category: "ui" },
  { id: "nunitosans", family: "Nunito Sans", category: "ui" },
  { id: "figtree", family: "Figtree", category: "ui" },
  { id: "rubik", family: "Rubik", category: "ui" },
  { id: "lexend", family: "Lexend", category: "ui" },
  { id: "ibmplexsans", family: "IBM Plex Sans", category: "ui" },
  { id: "firasans", family: "Fira Sans", category: "ui" },
  { id: "publicsans", family: "Public Sans", category: "ui" },
  // Geometric / display
  { id: "dmsans", family: "DM Sans", category: "geometric", popular: true },
  { id: "manrope", family: "Manrope", category: "geometric", popular: true },
  { id: "poppins", family: "Poppins", category: "geometric", popular: true },
  { id: "montserrat", family: "Montserrat", category: "geometric", popular: true },
  { id: "sora", family: "Sora", category: "geometric" },
  { id: "spacegrotesk", family: "Space Grotesk", category: "geometric", popular: true, range: "300..700" },
  { id: "urbanist", family: "Urbanist", category: "geometric" },
  { id: "jost", family: "Jost", category: "geometric" },
  { id: "quicksand", family: "Quicksand", category: "geometric", range: "300..700" },
  { id: "bricolage", family: "Bricolage Grotesque", category: "geometric" },
  { id: "syne", family: "Syne", category: "geometric" },
  // Gaming / HUD
  { id: "rajdhani", family: "Rajdhani", category: "gaming", popular: true },
  { id: "orbitron", family: "Orbitron", category: "gaming" },
  { id: "chakrapetch", family: "Chakra Petch", category: "gaming" },
  { id: "oxanium", family: "Oxanium", category: "gaming" },
  { id: "exo2", family: "Exo 2", category: "gaming" },
  { id: "russoone", family: "Russo One", category: "gaming" },
  { id: "teko", family: "Teko", category: "gaming", range: "300..700" },
  { id: "michroma", family: "Michroma", category: "gaming" },
  { id: "sharetechmono", family: "Share Tech Mono", category: "gaming" },
];

function stackFor(family) {
  return `'${family}', ${FALLBACK}`;
}

function slug(value) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

async function getCss(family, query) {
  const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@${query}&display=swap`;
  const response = await fetch(url, { headers: { "User-Agent": UA } });
  if (!response.ok) return null;
  return await response.text();
}

/** Splits Google's stylesheet into blocks, keeping the subset comment. */
function parseBlocks(css) {
  const blocks = [];
  const pattern = /\/\*\s*([\w-]+)\s*\*\/\s*@font-face\s*\{([^}]+)\}/g;
  let match;
  while ((match = pattern.exec(css)) !== null) {
    const subset = match[1];
    const body = match[2];
    const src = body.match(/src:\s*url\(([^)]+)\)/)?.[1];
    const weight = body.match(/font-weight:\s*([^;]+);/)?.[1]?.trim();
    const unicodeRange = body.match(/unicode-range:\s*([^;]+);/)?.[1]?.trim();
    const style = body.match(/font-style:\s*([^;]+);/)?.[1]?.trim() ?? "normal";
    if (src && weight) blocks.push({ subset, src, weight, unicodeRange, style });
  }
  return blocks;
}

async function fetchFamily(font) {
  const variable = await getCss(font.family, font.range ?? WEIGHT_RANGE);
  let blocks = variable ? parseBlocks(variable) : [];
  let isVariable = blocks.length > 0;
  if (!isVariable) {
    const staticCss = await getCss(font.family, STATIC_WEIGHTS.join(";"));
    if (!staticCss) throw new Error(`No css2 response for ${font.family}`);
    blocks = parseBlocks(staticCss);
  }
  blocks = blocks.filter((block) => KEEP_SUBSETS.has(block.subset));
  if (blocks.length === 0) throw new Error(`No usable subsets for ${font.family}`);

  const faces = [];
  const downloads = [];
  for (const block of blocks) {
    const name = isVariable
      ? `${font.id}-${block.subset}.woff2`
      : `${font.id}-${block.subset}-${block.weight}.woff2`;
    const target = join(FONT_DIR, name);
    if (!existsSync(target)) downloads.push({ src: block.src, target });
    faces.push({ ...block, name, local: `/fonts/${name}` });
  }

  for (const download of downloads) {
    const response = await fetch(download.src);
    if (!response.ok) throw new Error(`Download failed: ${download.src}`);
    await writeFile(download.target, Buffer.from(await response.arrayBuffer()));
  }

  return { faces, isVariable };
}

function renderFace(font, face) {
  return [
    `@font-face {`,
    `  font-family: '${font.family}';`,
    `  font-style: ${face.style};`,
    `  font-weight: ${face.weight};`,
    `  font-display: swap;`,
    `  src: url("${face.local}") format('woff2');`,
    face.unicodeRange ? `  unicode-range: ${face.unicodeRange};` : null,
    `}`,
  ]
    .filter(Boolean)
    .join("\n");
}

async function main() {
  await mkdir(FONT_DIR, { recursive: true });

  // Drop previously generated families so a renamed id never leaves orphans.
  // fonts.css files (Plus Jakarta Sans / Outfit) are not matching `ids-`.
  const ids = new Set(FAMILIES.map((font) => font.id));
  for (const entry of await readdir(FONT_DIR)) {
    const match = entry.match(/^([a-z0-9]+)-.*\.woff2$/);
    if (match && ids.has(match[1])) await rm(join(FONT_DIR, entry));
  }

  const cssChunks = [
    `/* GENERATED by scripts/build-app-fonts.mjs — do not edit by hand.`,
    ` * Optional interface typefaces, self-hosted so the UI is identical offline.`,
    ` * Each family covers latin, latin-ext and (where available) cyrillic.`,
    ` * Variable families ship one woff2 per subset; static ones ship 400-700.`,
    ` */`,
    ``,
  ];
  const registry = [];

  for (const font of FAMILIES) {
    const { faces, isVariable } = await fetchFamily(font);
    cssChunks.push(`/* ${font.family} — ${isVariable ? "variable" : "static"} */`);
    for (const face of faces) cssChunks.push(renderFace(font, face));
    cssChunks.push("");
    registry.push({
      id: font.id,
      family: font.family,
      stack: stackFor(font.family),
      category: font.category,
      popular: Boolean(font.popular),
      mostPopular: Boolean(font.mostPopular),
    });
    process.stdout.write(`${font.family}: ${faces.length} faces\n`);
  }

  cssChunks.push(`/* Choices map body, display and themed chrome onto one typeface. */`);
  for (const font of registry) {
    cssChunks.push(
      `html[data-app-font="${font.id}"] {`,
      `  --font-sans: ${font.stack};`,
      `  --font-display: var(--font-sans);`,
      `  --font-chrome: var(--font-sans);`,
      `}`,
      ``,
    );
  }

  const union = registry.map((font) => `"${font.id}"`).join(" | ");
  const tsChunks = [
    `/* GENERATED by scripts/build-app-fonts.mjs — do not edit by hand. */`,
    ``,
    `export type AppFontCategory = "ui" | "geometric" | "gaming";`,
    ``,
    `export type GeneratedAppFontId = ${union};`,
    ``,
    `export interface GeneratedAppFont {`,
    `  id: GeneratedAppFontId;`,
    `  family: string;`,
    `  /** CSS font-family value; also used for the live preview cards. */`,
    `  stack: string;`,
    `  category: AppFontCategory;`,
    `  popular: boolean;`,
    `  mostPopular: boolean;`,
    `}`,
    ``,
    `export const GENERATED_APP_FONTS: GeneratedAppFont[] = ${JSON.stringify(registry, null, 2)};`,
    ``,
  ];

  await writeFile(CSS_OUT, cssChunks.join("\n"), "utf8");
  await writeFile(TS_OUT, tsChunks.join("\n"), "utf8");
  console.log(`\nWrote ${CSS_OUT}`);
  console.log(`Wrote ${TS_OUT}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
