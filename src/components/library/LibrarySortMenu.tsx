import { useEffect, useRef, useState } from "react";
import {
  SORT_OPTIONS,
  SORT_LABEL_KEYS,
  type LibrarySort,
} from "../../hooks/useLibraryFilters";
import { useLanguage } from "../../context/LanguageContext";

interface LibrarySortMenuProps {
  value: LibrarySort;
  onChange: (sort: LibrarySort) => void;
  className?: string;
  /** Shared sort direction from LibraryFilterContext. */
  sortDirection?: "asc" | "desc";
  onToggleSortDirection?: () => void;
}

const SORT_LITERAL_LABEL_KEYS: Partial<Record<LibrarySort, string>> = {
  rating: "library.sort.ratingCritic",
  release_year: "library.sort.releaseYearNewest",
  size: "library.sort.sizeLargest",
  developer: "library.sort.developerAZ",
  platform: "library.sort.platformAZ",
  completion: "library.sort.completion",
  never_played: "library.sort.neverPlayed",
};

const SORT_ICONS: Record<LibrarySort, React.ReactNode> = {
  alphabetical: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h16" />
      <path d="M4 12h10" />
      <path d="M4 18h7" />
    </svg>
  ),
  date_added: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4" />
      <path d="M8 2v4" />
      <path d="M3 10h18" />
    </svg>
  ),
  most_played: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  ),
  recently_played: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </svg>
  ),
  rating: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  ),
  shortest: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12h13" />
      <path d="M12 7l5 5-5 5" />
      <path d="M21 5v14" />
    </svg>
  ),
  longest: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12H8" />
      <path d="M12 7l-5 5 5 5" />
      <path d="M3 5v14" />
    </svg>
  ),
  recently_completed: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  ),
  release_year: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  ),
  size: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8" />
    </svg>
  ),
  developer: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  platform: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" />
    </svg>
  ),
  completion: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
    </svg>
  ),
  never_played: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M5.5 5.5l13 13" />
    </svg>
  ),
};

/**
 * LibrarySortMenu: compact dropdown to reorder the library grid. Closes on
 * outside click and Escape.
 */
export default function LibrarySortMenu({
  value,
  onChange,
  className,
  sortDirection = "asc",
  onToggleSortDirection,
}: LibrarySortMenuProps) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Map<LibrarySort, HTMLButtonElement>>(new Map());

  const closeAndRestore = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return;
    // Move focus into the list on open (active option first).
    const raf = window.requestAnimationFrame(() => {
      (optionRefs.current.get(value) ?? optionRefs.current.get(SORT_OPTIONS[0]))
        ?.focus({ preventScroll: true });
    });
    function onDocClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") closeAndRestore();
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleListKeyDown = (e: React.KeyboardEvent) => {
    const idx = SORT_OPTIONS.findIndex(
      (opt) => document.activeElement === optionRefs.current.get(opt)
    );
    if (idx === -1) return;
    let next = idx;
    if (e.key === "ArrowDown") next = Math.min(SORT_OPTIONS.length - 1, idx + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, idx - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = SORT_OPTIONS.length - 1;
    else return;
    e.preventDefault();
    optionRefs.current.get(SORT_OPTIONS[next])?.focus({ preventScroll: true });
  };

  const sortLabel = (opt: LibrarySort) => {
    const literalKey = SORT_LITERAL_LABEL_KEYS[opt];
    return literalKey ? t(literalKey) : t(SORT_LABEL_KEYS[opt]);
  };

  return (
    <div ref={rootRef} className={`lib-sort${className ? " " + className : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`lib-sort-trigger${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={t("library.sortLibrary")}
      >
        <span className="lib-sort-trigger-icon" aria-hidden="true">{SORT_ICONS[value]}</span>
        <span className="lib-sort-trigger-label">{sortLabel(value)}{sortDirection === "desc" ? " ↓" : " ↑"}</span>
        <svg className="lib-sort-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <ul className="lib-sort-list" role="listbox" aria-label={t("library.sortLibrary")} onKeyDown={handleListKeyDown}>
          {SORT_OPTIONS.map((opt) => (
            <li key={opt} role="option" aria-selected={opt === value}>
              <button
                ref={(el) => {
                  if (el) optionRefs.current.set(opt, el);
                  else optionRefs.current.delete(opt);
                }}
                type="button"
                className={`lib-sort-option${opt === value ? " active" : ""}`}
                onClick={() => {
                  onChange(opt);
                  closeAndRestore();
                }}
              >
                <span className="lib-sort-option-icon" aria-hidden="true">{SORT_ICONS[opt]}</span>
                <span>{sortLabel(opt)}</span>
                {opt === value && (
                  <svg className="lib-sort-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                )}
              </button>
            </li>
          ))}
          {onToggleSortDirection && (
            <li>
              <button
                type="button"
                className="lib-sort-option"
                aria-pressed={sortDirection === "desc"}
                onClick={() => {
                  onToggleSortDirection();
                }}
              >
                <span>{sortDirection === "desc" ? t("library.sort.directionDescToAsc") : t("library.sort.directionAscToDesc")}</span>
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
