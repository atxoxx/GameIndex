import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

describe("startup CSS composition", () => {
  it("keeps detail-only stylesheets out of the eager App.css graph", () => {
    const appCss = read("../App.css");

    expect(appCss).not.toMatch(/@import\s+["'].*game-page\.css["']/);
    expect(appCss).not.toMatch(/@import\s+["'].*crackwatch\.css["']/);
  });

  it("loads the detail shell with every surface that renders its sections", () => {
    const gamePage = read("../pages/GamePage.tsx");
    const storeDetail = read("../pages/StoreGameDetail.tsx");
    // The Big Screen detail surfaces mount the same shared section bodies
    // (about, specs, languages, relations, ...), so they own the stylesheet too.
    const bigScreenDetail = read(
      "../components/bigscreen/layouts/detail/shared.tsx",
    );
    const bigScreenStoreDetail = read(
      "../components/store/BigScreenStoreGamePage.tsx",
    );

    expect(gamePage).toMatch(/import\s+["']\.\.\/styles\/game-page\.css["']/);
    expect(storeDetail).toMatch(/import\s+["']\.\.\/styles\/game-page\.css["']/);
    expect(bigScreenDetail).toMatch(
      /import\s+["']\.\.\/\.\.\/\.\.\/\.\.\/styles\/game-page\.css["']/,
    );
    expect(bigScreenStoreDetail).toMatch(
      /import\s+["']\.\.\/\.\.\/styles\/game-page\.css["']/,
    );
  });

  it("loads CrackWatch/ProtonDB chrome with the cards that use it", () => {
    expect(read("../components/CrackWatchCard.tsx")).toMatch(
      /import\s+["']\.\.\/styles\/crackwatch\.css["']/,
    );
    expect(read("../components/ProtonDBCard.tsx")).toMatch(
      /import\s+["']\.\.\/styles\/crackwatch\.css["']/,
    );
    // Store cards render their own CrackWatch badge outside those two cards.
    expect(read("../components/store/StoreGameCard.tsx")).toMatch(
      /import\s+["']\.\.\/\.\.\/styles\/crackwatch\.css["']/,
    );
  });

  it("keeps the eager context-menu chrome in the shell stylesheet", () => {
    const appCss = read("../App.css");
    const contextMenuCss = read("./context-menu.css");
    const gamePageCss = read("./game-page.css");

    expect(appCss).toMatch(/@import\s+["'].*context-menu\.css["']/);
    expect(contextMenuCss).toContain(".context-menu {");
    expect(contextMenuCss).toContain(".app-context-menu {");
    expect(contextMenuCss).toContain("@keyframes gameMenuIn");
    // The moved block must not remain in the detail chunk as well.
    expect(gamePageCss).not.toContain(".app-context-menu {");
    expect(gamePageCss).not.toContain("@keyframes gameMenuIn");
  });

  it("owns the image lightbox chrome with the component that portals it", () => {
    const imageLightbox = read("../components/game/ImageLightbox.tsx");
    const imageLightboxCss = read("../components/game/ImageLightbox.css");
    const gamePageCss = read("./game-page.css");

    expect(imageLightbox).toMatch(/import\s+["']\.\/ImageLightbox\.css["']/);
    expect(imageLightboxCss).toContain(".image-lightbox {");
    expect(imageLightboxCss).toContain(".image-lightbox__thumb.active {");
    expect(gamePageCss).not.toContain(".image-lightbox {");
  });

  it("owns Edit Game media-browser chrome with the edit modal", () => {
    const editModalCss = read("../components/game/edit/EditGameModal.css");
    const gamePageCss = read("./game-page.css");

    expect(editModalCss).toContain(".lb-browser-modal {");
    expect(editModalCss).toContain(".lb-browser-body {");
    expect(editModalCss).toContain(".lb-apply-btn {");
    expect(gamePageCss).not.toContain(".lb-browser-modal {");
    expect(gamePageCss).not.toContain(".lb-apply-btn {");
  });

  it("keeps edit-modal primitives and dead sidebar-card rules out of game-page.css", () => {
    const gamePageCss = read("./game-page.css");

    expect(gamePageCss).not.toMatch(/^\.edit-/m);
    expect(gamePageCss).not.toMatch(/^\.lb-sidebar-card/m);
    expect(gamePageCss).not.toMatch(/^\.game-edit-section\b/m);
    expect(gamePageCss).not.toMatch(/^\.game-edit-save\b/m);
    expect(gamePageCss).not.toMatch(/^\.game-edit-btn\.game-edit-btn-danger/m);

    // The detail shortcut controls GamePage still renders:
    expect(gamePageCss).toMatch(/^\.game-edit-btn\b/m);
    expect(gamePageCss).toMatch(/^\.game-edit-tab-shortcuts\b/m);

    // EditGameModal.css owns the shared form primitives.
    const editModalCss = read("../components/game/edit/EditGameModal.css");
    expect(editModalCss).toMatch(/^\.edit-form-grid\b/m);
    expect(editModalCss).toMatch(/^\.edit-field\b/m);
    expect(editModalCss).toMatch(/^\.edit-label\b/m);
    expect(editModalCss).toMatch(/^\.edit-input\b/m);
  });

  it("keeps Discover styles eager while shared cards and density controls use them", () => {
    // store-discover.css is imported by StoreGameCard (Wishlist/Store) and
    // DensityToggle (Library/Deals), so every removal must first move those
    // imports with it. This guard documents the current, verified decision.
    const main = read("../main.tsx");
    expect(main).toMatch(/import\s+["']\.\/styles\/store-discover\.css["']/);
  });
});
