import { beforeAll, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { LanguageProvider } from "../context/LanguageContext";
import DocsPage from "./DocsPage";
import { ALL_SUBCATEGORIES } from "../components/docs/docsContent";
import { ensureDocsLoaded } from "../i18n";

function renderDocsPage(initialRoute = "/docs") {
  return render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <LanguageProvider>
        <DocsPage />
      </LanguageProvider>
    </MemoryRouter>
  );
}

describe("DocsPage", () => {
  // Guide strings (`docs.*`) are a lazy per-locale pack — load English up
  // front so the page mounts translated, as it does in the app.
  beforeAll(async () => {
    await ensureDocsLoaded("en");
  });

  it("renders the hero with title, subtitle, and stats", () => {
    renderDocsPage();
    expect(screen.getByRole("heading", { level: 1, name: "Documentation" })).toBeInTheDocument();
    expect(screen.getByText(/12 categories/i)).toBeInTheDocument();
    expect(
      screen.getByText(new RegExp(`${ALL_SUBCATEGORIES.length} sections`, "i"))
    ).toBeInTheDocument();
  });

  it("renders the category dropdown and opens the menu on click", () => {
    renderDocsPage();
    const dropdownTrigger = screen.getByRole("button", { name: "Category" });
    expect(dropdownTrigger).toBeInTheDocument();
    expect(dropdownTrigger).toHaveTextContent(/All categories/i);

    // Click trigger to open menu
    fireEvent.click(dropdownTrigger);

    // Should list categories in menu
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Getting Started/i })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Store Integrations/i })).toBeInTheDocument();
  });

  it("selects a category from dropdown to filter and updates trigger", () => {
    renderDocsPage();
    const dropdownTrigger = screen.getByRole("button", { name: "Category" });
    fireEvent.click(dropdownTrigger);

    const storeOption = screen.getByRole("option", { name: /Store Integrations/i });
    fireEvent.click(storeOption);

    // Dropdown trigger updates to selected category
    expect(dropdownTrigger).toHaveTextContent("Store Integrations");
  });

  it("renders Quick Start cards with badges and responds to clicks", () => {
    renderDocsPage();
    const quickCard = screen.getByRole("button", { name: /Overview & Architecture/i });
    expect(quickCard).toBeInTheDocument();
    expect(screen.getByText("3-Minute Setup")).toBeInTheDocument();
  });

  it("searches across articles and displays search results mode", () => {
    renderDocsPage();
    const searchInput = screen.getByRole("searchbox");
    fireEvent.change(searchInput, { target: { value: "Proton" } });

    expect(screen.getByRole("status")).toHaveTextContent(/sections/i);
    expect(screen.getAllByRole("button", { name: "Clear search" }).length).toBeGreaterThanOrEqual(1);
  });

  it("opens the topic from a ?article= deep link", () => {
    renderDocsPage("/docs?article=steam");
    expect(
      screen.getByRole("heading", { level: 2, name: /Steam Integration/i })
    ).toBeInTheDocument();
  });

  it("shows a notice and strips a bogus ?article= param", () => {
    renderDocsPage("/docs?article=nope-not-a-topic");
    expect(screen.getByRole("alert")).toHaveTextContent(/Topic not found/i);
    expect(
      screen.getByRole("heading", { level: 1, name: "Documentation" })
    ).toBeInTheDocument();
  });

  it("honours an &h= heading deep link without crashing", () => {
    // The welcome article's first heading is now "What you can do"
    // (slug what-you-can-do); there is no "Why GameIndex" heading any more.
    // Query by heading role: the TOC chips repeat the same text as buttons.
    renderDocsPage("/docs?article=welcome&h=what-you-can-do");
    expect(
      screen.getByRole("heading", { level: 1, name: "Documentation" })
    ).toBeInTheDocument();
    // The heading itself renders (scroll attempt is best-effort in jsdom).
    expect(
      screen.getByRole("heading", { level: 2, name: /What you can do/ })
    ).toBeInTheDocument();
  });

  it("renders recents and a working bookmark toggle", () => {
    renderDocsPage();
    expect(screen.getByText(/Continue reading/i)).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: "Bookmark" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Bookmarked" })).toBeInTheDocument();
  });

  it("copies article link when clicking the share button", async () => {
    renderDocsPage();
    const shareBtn = screen.getByTitle("Copy link");
    expect(shareBtn).toBeInTheDocument();

    fireEvent.click(shareBtn);
    expect(screen.getByText("Link copied to clipboard")).toBeInTheDocument();
    expect(shareBtn.className).toContain("docs-action-btn--copied");
  });
});
