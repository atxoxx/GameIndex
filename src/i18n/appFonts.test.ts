import { describe, expect, it, vi } from "vitest";
import { APP_FONTS } from "../context/ThemeContext";
import { en } from "./en";
import { de } from "./de";
import { fr } from "./fr";
import { es } from "./es";
import { ru } from "./ru";
import { zhCN } from "./zh-CN";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const LOCALES: Record<string, Record<string, string>> = {
  en,
  de,
  fr,
  es,
  ru,
  "zh-CN": zhCN,
};

const REQUIRED_KEYS = [
  "settings.section.appearanceFont",
  "settings.font.label",
  "settings.font.desc",
  "settings.font.previewLabel",
];

describe("app font registry", () => {
  it("has a translated label for every font in every locale", () => {
    for (const [locale, dictionary] of Object.entries(LOCALES)) {
      for (const font of APP_FONTS) {
        expect(dictionary[font.nameKey], `${locale}: ${font.nameKey}`).toBeTruthy();
        expect(dictionary[font.nameKey]).not.toBe(font.nameKey);
      }
    }
  });

  it("has the section, description, and preview strings in every locale", () => {
    for (const [locale, dictionary] of Object.entries(LOCALES)) {
      for (const key of REQUIRED_KEYS) {
        expect(dictionary[key], `${locale}: ${key}`).toBeTruthy();
        expect(dictionary[key]).not.toBe(key);
      }
    }
  });
});
