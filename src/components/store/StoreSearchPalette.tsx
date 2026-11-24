import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "../../context/LanguageContext";
import { useSearchSuggestions } from "../../hooks/useSearchSuggestions";
import StoreHighlightText from "./StoreHighlightText";
import { tokenizeSearchQuery, classifyStoreSuggestion } from "./storeSearchQuery";
import { foldSearchText } from "../../utils/search";
import { STORE_POPULAR_SEARCHES, type StoreGameSummary } from "../../types/game";
import type { StoreCatalogue } from "../../hooks/useStoreCatalogue";
import { handleStorePaletteShortcut } from "./storePaletteShortcut";

interface StoreSearchPaletteProps {
  catalogue: StoreCatalogue;
}

function classifySuggestion(
  g: StoreGameSummary,
  tokens: string[],
  foldedQuery: string
): "title" | "genre" | "platform" {
  return classifyStoreSuggestion(g, tokens, foldedQuery);
}

export default function StoreSearchPalette({ catalogue }: StoreSearchPaletteProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const { t } = useLanguage();

  const { suggestions, loading } = useSearchSuggestions(query, open);

  const trimmed = query.trim();
  const qLower = foldSearchText(trimmed);
  const tokens = useMemo(() => tokenizeSearchQuery(trimmed), [trimmed]);

  const groups = useMemo(() => {
    if (suggestions.length === 0 || trimmed.length < 2) return [];
    const map: Record<string, StoreGameSummary[]> = { title: [], genre: [], platform: [] };
    for (const g of suggestions) {
      const grp = classifySuggestion(g, tokens, qLower);
      map[grp].push(g);
    }
    const def: { key: string; labelKey: string; items: StoreGameSummary[] }[] = [
      { key: "title", labelKey: "store.search.groupTitle", items: map.title },
      { key: "genre", labelKey: "store.search.groupGenre", items: map.genre },
      { key: "platform", labelKey: "store.search.groupPlatform", items: map.platform },
    ];
    return def.filter((g) => g.items.length > 0);
  }, [suggestions, trimmed, tokens, qLower]);

  const flatGrouped = useMemo(() => {
    if (groups.length === 0) return suggestions;
    return groups.flatMap((g) => g.items);
  }, [groups, suggestions]);

  const showEmptyState = trimmed.length < 2;
  const showSuggestions = trimmed.length >= 2 && flatGrouped.length > 0;

  // TopNav owns the global shortcut; this is only a guarded local fallback.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      handleStorePaletteShortcut(e, () => {
        setOpen((prev) => !prev);
        if (!open) {
          setQuery(catalogue.searchQuery);
          setSelectedIndex(-1);
        }
      });
      if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, catalogue.searchQuery]);

  // Focus input when opened + lock scroll + focus trap origin
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    // sync query from catalogue on open
    setQuery(catalogue.searchQuery);
    setSelectedIndex(-1);
    // delay focus to allow modal mount
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [open, catalogue.searchQuery]);

  // Close on outside mousedown/touchstart on scrim (handled via scrim onClick)
  // Also handle focus trap: keep focus inside modal
  const handleModalKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) => {
          const len = flatGrouped.length;
          if (len === 0) return -1;
          return prev < len - 1 ? prev + 1 : 0;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((prev) => {
          const len = flatGrouped.length;
          if (len === 0) return -1;
          return prev > 0 ? prev - 1 : len - 1;
        });
      } else if (e.key === "Enter") {
        if (selectedIndex >= 0 && selectedIndex < flatGrouped.length) {
          e.preventDefault();
          const picked = flatGrouped[selectedIndex];
          setOpen(false);
          if (catalogue.onCardClick) catalogue.onCardClick(picked);
        } else if (trimmed.length >= 1) {
          e.preventDefault();
          // Apply query via immediate flush path
          if (catalogue.applyExternalQuery) catalogue.applyExternalQuery(trimmed);
          else if (catalogue.setSearchQueryImmediate) catalogue.setSearchQueryImmediate(trimmed);
          else catalogue.setSearchQuery(trimmed);
          setOpen(false);
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
      } else if (e.key === "Tab") {
        const root = modalRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    },
    [flatGrouped, selectedIndex, trimmed, catalogue]
  );

  // Reset selection when query changes
  useEffect(() => {
    setSelectedIndex(-1);
  }, [query]);

  if (!open) return null;

  return createPortal(
    <div
      className="store-search-palette-scrim"
      role="dialog"
      aria-modal="true"
      aria-label={t("store.search.paletteAria")}
      onClick={() => setOpen(false)}
    >
      <div
        className="store-search-palette"
        ref={modalRef}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleModalKeyDown}
      >
        <div className="store-search-palette-header">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{ color: "var(--color-text-muted)", flexShrink: 0 }}
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            className="store-search-palette-input"
            placeholder={t("store.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t("store.searchPlaceholder")}
            role="combobox"
            aria-expanded={showSuggestions || showEmptyState}
            aria-controls="store-palette-listbox"
            aria-activedescendant={
              selectedIndex >= 0 && flatGrouped[selectedIndex]
                ? `store-palette-option-${flatGrouped[selectedIndex].id}`
                : undefined
            }
            aria-autocomplete="list"
          />
          <kbd className="store-search-palette-kbd">ESC</kbd>
        </div>

        <div className="store-search-palette-body" id="store-palette-listbox" role="listbox" aria-label={t("store.search.suggestions")}>
          {loading && trimmed.length >= 2 && flatGrouped.length === 0 ? (
            <div className="store-search-dropdown-loading" style={{ padding: "var(--space-lg)" }}>
              <span className="store-search-spinner" aria-hidden="true" />
              <span>{t("store.searching")}</span>
            </div>
          ) : showSuggestions ? (
            groups.length > 0 ? (
              groups.map((group) => (
                <div key={group.key} className="store-search-group">
                  <div className="store-search-group-header">{t(group.labelKey)}</div>
                  {group.items.map((g) => {
                    const flatIdx = flatGrouped.indexOf(g);
                    const isActive = flatIdx === selectedIndex;
                    return (
                      <button
                        key={g.id}
                        id={`store-palette-option-${g.id}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        className={`store-search-suggestion${isActive ? " selected" : ""}`}
                        data-game-detail-route={`/store/${g.slug}`}
                        data-game-detail-title={g.name}
                        onClick={() => {
                          setOpen(false);
                          if (catalogue.onCardClick) catalogue.onCardClick(g);
                        }}
                        onMouseEnter={() => setSelectedIndex(flatIdx)}
                      >
                        {g.coverUrl ? (
                          <img src={g.coverUrl} alt="" className="store-search-suggestion-thumb" loading="lazy" />
                        ) : (
                          <span className="store-search-suggestion-thumb placeholder" />
                        )}
                        <div className="store-search-suggestion-info">
                          <span className="store-search-suggestion-name">
                            <StoreHighlightText text={g.name} query={trimmed} />
                          </span>
                          <div className="store-search-suggestion-meta">
                            {g.firstReleaseDate && (
                              <span className="store-search-suggestion-year">
                                {new Date(g.firstReleaseDate).getFullYear()}
                              </span>
                            )}
                            {g.genres && g.genres.length > 0 && (
                              <span className="store-search-suggestion-genre">{g.genres[0]}</span>
                            )}
                          </div>
                        </div>
                        {g.rating != null && (
                          <span className="store-search-suggestion-score">
                            <svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10" aria-hidden="true">
                              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                            </svg>
                            {Math.round(g.rating)}%
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            ) : (
              flatGrouped.map((g) => {
                const flatIdx = flatGrouped.indexOf(g);
                const isActive = flatIdx === selectedIndex;
                return (
                  <button
                    key={g.id}
                    id={`store-palette-option-${g.id}`}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`store-search-suggestion${isActive ? " selected" : ""}`}
                    data-game-detail-route={`/store/${g.slug}`}
                    data-game-detail-title={g.name}
                    onClick={() => {
                      setOpen(false);
                      if (catalogue.onCardClick) catalogue.onCardClick(g);
                    }}
                    onMouseEnter={() => setSelectedIndex(flatIdx)}
                  >
                    {g.coverUrl ? (
                      <img src={g.coverUrl} alt="" className="store-search-suggestion-thumb" loading="lazy" />
                    ) : (
                      <span className="store-search-suggestion-thumb placeholder" />
                    )}
                    <div className="store-search-suggestion-info">
                      <span className="store-search-suggestion-name">
                        <StoreHighlightText text={g.name} query={trimmed} />
                      </span>
                      <div className="store-search-suggestion-meta">
                        {g.firstReleaseDate && (
                          <span className="store-search-suggestion-year">
                            {new Date(g.firstReleaseDate).getFullYear()}
                          </span>
                        )}
                        {g.genres && g.genres.length > 0 && <span className="store-search-suggestion-genre">{g.genres[0]}</span>}
                      </div>
                    </div>
                    {g.rating != null && (
                      <span className="store-search-suggestion-score">
                        <svg viewBox="0 0 24 24" fill="currentColor" width="10" height="10" aria-hidden="true">
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                        {Math.round(g.rating)}%
                      </span>
                    )}
                  </button>
                );
              })
            )
          ) : showEmptyState ? (
            <div style={{ padding: "var(--space-sm) 0" }}>
              {catalogue.recentSearches.length > 0 && (
                <div className="store-search-section">
                  <div className="store-search-section-title store-search-section-title-row">
                    <span>{t("store.search.recentSearches")}</span>
                    {catalogue.clearRecentSearches && (
                      <button type="button" className="store-search-clear-all" onClick={catalogue.clearRecentSearches}>
                        {t("store.search.clearRecent")}
                      </button>
                    )}
                  </div>
                  {catalogue.recentSearches.map((q) => (
                    <div key={q} className="store-search-recent-row">
                      <button
                        type="button"
                        className="store-search-recent"
                        onClick={() => {
                          setQuery(q);
                          // apply immediately and close
                          if (catalogue.applyExternalQuery) catalogue.applyExternalQuery(q);
                          else if (catalogue.setSearchQueryImmediate) catalogue.setSearchQueryImmediate(q);
                          else catalogue.setSearchQuery(q);
                          setOpen(false);
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="9" />
                          <polyline points="12 7 12 12 15 14" />
                        </svg>
                        <span>{q}</span>
                      </button>
                      {catalogue.removeRecentSearch && (
                        <button
                          type="button"
                          className="store-search-recent-remove"
                          onClick={() => catalogue.removeRecentSearch(q)}
                          aria-label={t("store.search.removeRecentAria", { query: q })}
                          title={t("common.remove")}
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <div className="store-search-section">
                <div className="store-search-section-title">{t("store.popularSearches")}</div>
                <div className="store-search-popular-chips">
                  {STORE_POPULAR_SEARCHES.map((q) => (
                    <button
                      key={q}
                      type="button"
                      className="store-search-popular-chip"
                      onClick={() => {
                        setQuery(q);
                        if (catalogue.applyExternalQuery) catalogue.applyExternalQuery(q);
                        else if (catalogue.setSearchQueryImmediate) catalogue.setSearchQueryImmediate(q);
                        else catalogue.setSearchQuery(q);
                        setOpen(false);
                      }}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="store-search-dropdown-empty" style={{ padding: "var(--space-lg)" }}>
              <span>{t("store.search.noSuggestions")}</span>
            </div>
          )}
        </div>

        <div className="store-search-palette-footer">
          <span>
            <kbd>↵</kbd> {t("common.select")}
          </span>
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> {t("commandPalette.hintNavigate")}
          </span>
          <span>
            <kbd>ESC</kbd> {t("common.close")}
          </span>
          <span style={{ marginLeft: "auto", opacity: 0.7 }}>Ctrl+K</span>
        </div>
      </div>
    </div>,
    document.body
  );
}
