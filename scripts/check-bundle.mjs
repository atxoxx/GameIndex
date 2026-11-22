#!/usr/bin/env node
/**
 * Bundle-size gate for CI. Fails the build when the emitted JS regresses
 * past the budgets below. Run after `npm run build` (needs dist/assets).
 *
 * Budgets are in raw bytes and deliberately carry headroom so the gate
 * catches regressions rather than normal churn. Only the base locale
 * dictionaries are measured here; the in-app guide strings (`docs.*`) ship
 * as separate on-demand packs and are not part of the language switch cost.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// `npm run build:web` emits dist/, the Electron build emits out/renderer/.
const distAssets = join(root, "dist", "assets");
const electronAssets = join(root, "out", "renderer", "assets");
const assetsDir = existsSync(electronAssets) ? electronAssets : distAssets;

const BUDGETS = {
  entry: 950_000, // index-*.js — cold-boot critical path
  // ru is the largest base dictionary (2-byte Cyrillic UTF-8; next is fr).
  // Recalibrated 2026-11-22: the dictionaries have grown since the last
  // 650 KB/9.5 MB calibration (ru is ~842 KB in both the Vite and
  // electron-vite production builds), and the 850 KB budget had only ~8 KB of
  // headroom - one translation batch would have failed CI for normal churn.
  // The gate catches a lost lazy-split or an accidental eager import, not a
  // few weeks of new strings, so keep real headroom here.
  locale: 920_000,
  // All JS combined. The VR mods catalogue and details JSON now ship as
  // `out/renderer/data` assets fetched at runtime, so the old 16 MB ceiling
  // keeps ample headroom (~11.5 MB now) while still failing on a lost
  // lazy-split elsewhere.
  total: 16_000_000,
};

const LOCALE_PREFIXES = ["de-", "fr-", "es-", "ru-", "zh-CN-"];

let entries;
try {
  entries = readdirSync(assetsDir).filter((f) => f.endsWith(".js"));
} catch {
  console.error("check-bundle: dist/assets not found — run `npm run build` first.");
  process.exit(1);
}

const sizeOf = (f) => statSync(join(assetsDir, f)).size;

const entryFiles = entries.filter((f) => f.startsWith("index-"));
const entryMax = Math.max(0, ...entryFiles.map(sizeOf));

const localeFiles = entries.filter((f) => LOCALE_PREFIXES.some((p) => f.startsWith(p)));
const localeMax = Math.max(0, ...localeFiles.map(sizeOf));

const total = entries.reduce((sum, f) => sum + sizeOf(f), 0);

const failures = [];
if (entryMax > BUDGETS.entry) {
  failures.push(`entry chunk ${entryMax.toLocaleString()} B exceeds ${BUDGETS.entry.toLocaleString()} B (${entryFiles.join(", ")})`);
}
if (localeMax > BUDGETS.locale) {
  failures.push(`largest locale chunk ${localeMax.toLocaleString()} B exceeds ${BUDGETS.locale.toLocaleString()} B`);
}
if (total > BUDGETS.total) {
  failures.push(`total JS ${total.toLocaleString()} B exceeds ${BUDGETS.total.toLocaleString()} B`);
}

console.log(
  `check-bundle: entry ${entryMax.toLocaleString()} B, largest locale ${localeMax.toLocaleString()} B, total ${total.toLocaleString()} B`,
);

if (failures.length > 0) {
  console.error("check-bundle FAILED:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log("check-bundle OK");
