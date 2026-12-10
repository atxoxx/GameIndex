import { describe, expect, it } from "vitest";
import { ensureDocsLoaded, isDocsLoaded, translate, type TranslationDict } from "./index";
import { docsDe } from "./docs/docsDe";
import { DOC_CATEGORIES } from "../../components/docs/docsData";

// Registry topic ids — docsData.ts is index-only; bodies live in the packs.
const TOPIC_IDS: string[] = DOC_CATEGORIES.flatMap((category) =>
  category.subcategories.map((topic) => topic.id),
);

// Same dynamic loaders ensureDocsLoaded() uses in src/i18n/index.ts.
const DOC_PACK_LOADERS: Array<{ lang: string; load: () => Promise<TranslationDict> }> = [
  { lang: "en", load: async () => (await import("./docs/docsEn")).docsEn },
  { lang: "de", load: async () => (await import("./docs/docsDe")).docsDe },
  { lang: "es", load: async () => (await import("./docs/docsEs")).docsEs },
  { lang: "fr", load: async () => (await import("./docs/docsFr")).docsFr },
  { lang: "ru", load: async () => (await import("./docs/docsRu")).docsRu },
  { lang: "zh-CN", load: async () => (await import("./docs/docsZhCN")).docsZhCN },
];

// Non-topic (chrome) keys, enumerated from the packs:
// - single-suffix keys: docs.title, docs.subtitle, docs.toc, docs.prev, ...
// - docs.badge.* (badge labels), docs.cat.* (category labels),
//   docs.group.* (rail group labels), docs.qs.*.* (quick-start cards)
const NON_TOPIC_PREFIXES = ["docs.badge.", "docs.cat.", "docs.group.", "docs.qs."] as const;

function isChromeKey(key: string): boolean {
  if (NON_TOPIC_PREFIXES.some((prefix) => key.startsWith(prefix))) return true;
  const rest = key.slice("docs.".length);
  return !rest.includes(".");
}

async function loadAllPacks(): Promise<Array<{ lang: string; pack: TranslationDict }>> {
  return Promise.all(
    DOC_PACK_LOADERS.map(async ({ lang, load }) => ({ lang, pack: await load() })),
  );
}

describe("docs dictionary packs", () => {
  it("merges a locale's guide strings on demand", async () => {
    expect(isDocsLoaded("de")).toBe(false);
    // Base dictionaries no longer carry `docs.*`, so the key falls through.
    expect(translate("docs.title", "de")).toBe("docs.title");

    await ensureDocsLoaded("de");

    expect(isDocsLoaded("de")).toBe(true);
    expect(translate("docs.title", "de")).toBe(docsDe["docs.title"]);
  });

  it("stays a no-op for repeats and unsupported locales", async () => {
    await expect(ensureDocsLoaded("de")).resolves.toBeUndefined();
    await expect(ensureDocsLoaded("xx")).resolves.toBeUndefined();
    expect(isDocsLoaded("xx")).toBe(false);
  });

  it("has a title and a body for every registry topic in all six packs", async () => {
    const packs = await loadAllPacks();
    const missing: string[] = [];
    for (const { lang, pack } of packs) {
      for (const id of TOPIC_IDS) {
        if (!pack[`docs.${id}.title`]) missing.push(`${lang}: docs.${id}.title`);
        if (!pack[`docs.${id}.body`]) missing.push(`${lang}: docs.${id}.body`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("has no orphan topic keys without a registry topic", async () => {
    const packs = await loadAllPacks();
    const topicKey = /^docs\.([a-z0-9-]+)\.(title|body)$/;
    const orphans: string[] = [];
    for (const { lang, pack } of packs) {
      for (const key of Object.keys(pack)) {
        if (isChromeKey(key)) continue;
        const match = topicKey.exec(key);
        if (match && !TOPIC_IDS.includes(match[1])) orphans.push(`${lang}: ${key}`);
      }
    }
    expect(orphans).toEqual([]);
  });

  it("has no English pack body starting with a backtick", async () => {
    const packs = await loadAllPacks();
    const en = packs.find(({ lang }) => lang === "en");
    expect(en).toBeDefined();
    const bad = Object.entries(en!.pack)
      .filter(([key, value]) => key.endsWith(".body") && value.startsWith("`"))
      .map(([key]) => key);
    expect(bad).toEqual([]);
  });

  it("has docs.other-stores.title in all packs", async () => {
    const packs = await loadAllPacks();
    for (const { lang, pack } of packs) {
      expect(pack["docs.other-stores.title"], lang).toBeTruthy();
    }
  });
});
