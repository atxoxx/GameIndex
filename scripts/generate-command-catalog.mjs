/**
 * Single source of truth for GameIndex backend command names.
 *
 * The runtime registry (`electron/main/commands/index.ts`) reads COMMAND_CATALOG
 * and installs a rejecting stub for every name that no real handler took. This
 * script derives the two human-facing mirrors of that list from the actual
 * source, so the docs cannot drift away from the code:
 *
 *   - electron/main/commands/COMMANDS.txt       plain-text mirror of the catalog
 *   - electron/main/commands/STUBS_BY_AREA.md   commands with no real handler
 *
 * Usage:
 *   node scripts/generate-command-catalog.mjs            # report only
 *   node scripts/generate-command-catalog.mjs --write    # regenerate the two files
 *
 * The catalog itself (`commandCatalog.ts`) stays the authoritative list of
 * names the renderer may call (including names that are still stubbed). New
 * handlers are discovered by scanning the registrars; a handler for a name
 * that is not yet in the catalog is reported so it can be added deliberately.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const COMMANDS_DIR = path.join(ROOT, "electron", "main", "commands");
const CATALOG_FILE = path.join(COMMANDS_DIR, "commandCatalog.ts");
const COMMANDS_TXT = path.join(COMMANDS_DIR, "COMMANDS.txt");
const STUBS_MD = path.join(COMMANDS_DIR, "STUBS_BY_AREA.md");

/** Return the substring inside the braces beginning at `open` (a `{`). */
function blockFrom(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  return "";
}

/** Keys of a command record: top-level `name: handler,` entries in a block. */
function keysOfBlock(block) {
  const rows = [];
  for (const line of block.split(/\r?\n/)) {
    const m = line.match(/^(\s+)([A-Za-z_$][\w$]*)\s*:\s*(\(|async\b|\w)/);
    if (m) rows.push({ indent: m[1].length, name: m[2] });
    else {
      const q = line.match(/^(\s+)"([A-Za-z_$][\w$]*)"\s*:/);
      if (q) rows.push({ indent: q[1].length, name: q[2] });
    }
  }
  if (rows.length === 0) return [];
  const min = Math.min(...rows.map((r) => r.indent));
  return rows.filter((r) => r.indent === min).map((r) => r.name);
}

/** Every .ts file that can register a command. */
function registrarFiles() {
  const files = [];
  for (const entry of fs.readdirSync(COMMANDS_DIR)) {
    if (entry.endsWith(".ts")) files.push(path.join(COMMANDS_DIR, entry));
  }
  files.push(path.join(ROOT, "electron", "main", "index.ts"));
  const surfaces = path.join(ROOT, "electron", "main", "surfaces");
  for (const entry of fs.readdirSync(surfaces)) {
    if (entry.endsWith(".ts")) files.push(path.join(surfaces, entry));
  }
  return files;
}

function readCatalog() {
  const text = fs.readFileSync(CATALOG_FILE, "utf8");
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*"([^"]+)",?\s*$/);
    if (m) names.push(m[1]);
  }
  return names;
}

/** Keys of the `BETA_KEYS` array in features/integrations/betaStores.ts. */
function readBetaKeys() {
  const file = path.join(
    ROOT,
    "electron",
    "main",
    "features",
    "integrations",
    "betaStores.ts",
  );
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const m = text.match(/BETA_KEYS[^=]*=\s*\[([^\]]*)\]/s);
  if (!m) return [];
  return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

function readImplemented() {
  const implemented = new Set();
  for (const file of registrarFiles()) {
    const text = fs.readFileSync(file, "utf8");
    // Named records: `export const fooCommands: Record<...> = { ... };`
    // The variable name varies (`storeCommands`, but also plain `commands`),
    // so match any `const <name>: Record<..., CommandHandler> = {`.
    const recordRe = /(?:export\s+const|const)\s+\w+\s*:\s*Record<string,\s*CommandHandler>\s*=\s*\{/g;
    for (const m of text.matchAll(recordRe)) {
      const open = text.indexOf("{", m.index + m[0].length - 1);
      for (const name of keysOfBlock(blockFrom(text, open))) implemented.add(name);
    }
    // Inline records: `registerCommands({ ... })`
    const inlineRe = /\bregisterCommands\(\s*\{/g;
    for (const m of text.matchAll(inlineRe)) {
      const open = text.indexOf("{", m.index + m[0].length - 1);
      for (const name of keysOfBlock(blockFrom(text, open))) implemented.add(name);
    }
    // Direct registrations: `registerCommand("name", ...)` or
    // `registerTypedCommand("name", ...)` (possibly multiline).
    const directRe = /\bregister(?:Typed)?Command\(\s*"([^"]+)"/g;
    for (const m of text.matchAll(directRe)) implemented.add(m[1]);
    // Computed registrations in integrations.ts:
    // `for (const key of BETA_KEYS) integrationCommands[`${key}_is_authenticated`] = ...`
    // Expand the cross-product of the BETA_KEYS array (from betaStores.ts)
    // with every template-literal prefix/suffix around the `${key}` hole.
    if (path.basename(file) === "integrations.ts") {
      const betaKeys = readBetaKeys();
      const computedRe = /`([^`$]*)\$\{\w+\}([^`$]*)`/g;
      for (const m of text.matchAll(computedRe)) {
        for (const key of betaKeys) implemented.add(`${m[1]}${key}${m[2]}`);
      }
    }
  }
  return implemented;
}

const catalog = readCatalog();
const implemented = readImplemented();
const catalogSet = new Set(catalog);
const stubs = catalog.filter((n) => !implemented.has(n));
const extraneous = [...implemented].filter((n) => !catalogSet.has(n)).sort();

const write = process.argv.includes("--write");

function stubMarkdown() {
  const lines = [];
  lines.push("# Commands without a real handler (runtime stubs)");
  lines.push("");
  lines.push(
    "The backend registers a real handler for each implemented command and then",
  );
  lines.push(
    "installs a rejecting stub for every `COMMAND_CATALOG` name that no handler",
  );
  lines.push(
    "claimed (`electron/main/commands/index.ts`, `registerStubCommands`). The live",
  );
  lines.push(
    "list is `getStubbedCommandNames()`; in a smoke run set `GI_SMOKE_DUMP=1` to",
  );
  lines.push(
    "write it to `%TEMP%\\gameindex-stubs.txt`. This file is a snapshot of that",
  );
  lines.push(
    "same set, generated from the registrars by",
  );
  lines.push(
    "`node scripts/generate-command-catalog.mjs --write`. Refresh it after adding",
  );
  lines.push("or removing command handlers.");
  lines.push("");
  lines.push(
    `**${catalog.length} catalog names - ${implemented.size} registered handlers (including ${extraneous.length} outside the catalog) = ${stubs.length} stubs.**`,
  );
  lines.push("");
  lines.push(
    "> A stub rejects the call with",
  );
  lines.push(
    '> `[gameindex] "<name>" is not implemented in the Electron build yet`.',
  );
  lines.push(
    "> A name here means the renderer calls it but no backend feature owns it yet.",
  );
  lines.push("");
  // Group by the prefix before the first underscore ("area" in the filename).
  const byArea = new Map();
  for (const name of stubs) {
    const area = name.split("_")[0];
    if (!byArea.has(area)) byArea.set(area, []);
    byArea.get(area).push(name);
  }
  for (const [area, names] of [...byArea.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    lines.push(`## ${area} (${names.length})`);
    lines.push("");
    for (const name of names.sort()) lines.push(`- \`${name}\``);
    lines.push("");
  }
  return lines.join("\n");
}

if (write) {
  fs.writeFileSync(
    COMMANDS_TXT,
    [
      "# Every backend command name the renderer may invoke.",
      "# Generated from commandCatalog.ts by scripts/generate-command-catalog.mjs --write.",
      "# Do not edit by hand; add/rename handlers in electron/main/commands first.",
      ...[...catalog].sort(),
      "",
    ].join("\n"),
  );
  fs.writeFileSync(STUBS_MD, stubMarkdown());
  console.log(
    `Wrote ${COMMANDS_TXT} (${catalog.length} names) and ${STUBS_MD} (${stubs.length} stubs).`,
  );
} else {
  console.log(`Catalog names: ${catalog.length}`);
  console.log(`Registered handlers: ${implemented.size}`);
  console.log(`Stubbed catalog names: ${stubs.length}`);
  console.log(`Handlers outside catalog: ${extraneous.length}`);
  if (extraneous.length) console.log(`  ${extraneous.join(", ")}`);
  console.log("--- STUBS ---");
  for (const name of stubs) console.log(name);
}
