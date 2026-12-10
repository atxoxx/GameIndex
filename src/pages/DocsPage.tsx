import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowUp,
  Bookmark,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Layers,
  Search,
  Share2,
  Sparkles,
  FileText,
  X,
} from "lucide-react";
import { useLanguage } from "../context/LanguageContext";
import { useDocsDictionary } from "../hooks/useDocsDictionary";
import { useToastOptional } from "../context/ToastContext";
import { translate } from "../i18n";
import { scoreMatch } from "../components/command-palette/commandPaletteUtils";
import {
  ALL_SUBCATEGORIES,
  DOC_CATEGORIES,
  DocBody,
  docReadMinutes,
  extractHeadings,
  findCategoryBySubId,
  findSubcategoryById,
  QUICK_START_CARDS,
  type DocBadgeType,
  type DocCategory,
  type DocSubcategory,
  type InPageHeading,
  type QuickStartCard,
} from "../components/docs/docsContent";
import "../styles/page-docs.css";

function getScrollContainer(node: HTMLElement | null): HTMLElement {
  let parent = node?.parentElement;
  while (parent && parent !== document.body) {
    const { overflowY } = window.getComputedStyle(parent);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      parent.scrollHeight > parent.clientHeight
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return (
    (document.querySelector(".app-main") as HTMLElement) ||
    (document.querySelector(".main-content") as HTMLElement) ||
    (document.documentElement as HTMLElement)
  );
}

function scrollBehavior(): ScrollBehavior {
  return typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}

const SCROLL_MEMORY_KEY = "gamelib.docs.scrollPositions";
const RECENTS_KEY = "gamelib.docs.recents";
const BOOKMARKS_KEY = "gamelib.docs.bookmarks";
const READING_PREFS_KEY = "gamelib.docs.readingPrefs";

function loadScrollMemory(): Record<string, number> {
  try {
    const raw = sessionStorage.getItem(SCROLL_MEMORY_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function loadStringList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === "string")
      : [];
  } catch {
    return [];
  }
}

type ReadingFontSize = "s" | "m" | "l";
interface ReadingPrefs {
  fontSize: ReadingFontSize;
  comfortable: boolean;
}

function loadReadingPrefs(): ReadingPrefs {
  try {
    const raw = localStorage.getItem(READING_PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return {
      fontSize:
        parsed?.fontSize === "s" || parsed?.fontSize === "l" ? parsed.fontSize : "m",
      comfortable: Boolean(parsed?.comfortable),
    };
  } catch {
    return { fontSize: "m", comfortable: false };
  }
}

function highlightedExcerpt(body: string, query: string): ReactNode {
  const clean = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>#|]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const needle = query.trim();
  if (!needle) return clean.slice(0, 180);
  const lower = clean.toLowerCase();
  let idx = lower.indexOf(needle.toLowerCase());
  if (idx < 0) {
    const token = needle.split(/\s+/).find((tok) => tok.length >= 3);
    if (token) idx = lower.indexOf(token.toLowerCase());
  }
  if (idx < 0) return clean.slice(0, 180);
  const start = Math.max(0, idx - 70);
  const end = Math.min(clean.length, idx + needle.length + 90);
  const matchLen = needle.length;
  return (
    <>
      {start > 0 ? "…" : ""}
      {clean.slice(start, idx)}
      <mark>{clean.slice(idx, idx + matchLen)}</mark>
      {clean.slice(idx + matchLen, end)}
      {end < clean.length ? "…" : ""}
    </>
  );
}

function DocsPageContent({ switching }: { switching: boolean }) {
  const { t, language } = useLanguage();
  const toast = useToastOptional();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // URL state synchronization
  const articleParam = searchParams.get("article");
  const qParam = searchParams.get("q");
  const hParam = searchParams.get("h");
  const initialSubId =
    articleParam && findSubcategoryById(articleParam)
      ? articleParam
      : "welcome";

  const [activeSubId, setActiveSubId] = useState<string>(initialSubId);
  const [query, setQuery] = useState<string>(() => qParam ?? "");
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);
  const [copiedLink, setCopiedLink] = useState<boolean>(false);
  const [copiedText, setCopiedText] = useState<boolean>(false);
  const [showTop, setShowTop] = useState<boolean>(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string>("");
  const [bogusArticle, setBogusArticle] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>("");
  const [progress, setProgress] = useState<number>(0);
  const [recents, setRecents] = useState<string[]>(() => loadStringList(RECENTS_KEY));
  const [bookmarks, setBookmarks] = useState<string[]>(() => loadStringList(BOOKMARKS_KEY));
  const [readingPrefs, setReadingPrefs] = useState<ReadingPrefs>(loadReadingPrefs);

  // Categories accordion state: all expanded by default
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    () => new Set(DOC_CATEGORIES.map((c) => c.id))
  );

  const pageRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const articleTitleRef = useRef<HTMLHeadingElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const dropdownTriggerRef = useRef<HTMLButtonElement>(null);
  const activeSidebarItemRef = useRef<HTMLButtonElement>(null);
  const isScrollingRef = useRef<boolean>(false);
  const activeSubIdRef = useRef(activeSubId);
  activeSubIdRef.current = activeSubId;
  const firstRenderRef = useRef(true);
  const scrollMemoryRef = useRef<Record<string, number>>(loadScrollMemory());
  const lastScrollSaveRef = useRef<number>(0);
  const qWriteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastQWrittenRef = useRef<string | null>(null);
  // Pending post-navigation scroll/focus intent for the next article render.
  const navIntentRef = useRef<{ mode: "top" | "restore" | "heading"; headingId?: string; focus: boolean }>({
    mode: "top",
    focus: false,
  });

  const saveScrollPosition = useCallback((subId: string) => {
    const container = getScrollContainer(pageRef.current);
    const isViewport = container === document.documentElement || container === document.body;
    const top = isViewport ? window.scrollY : container.scrollTop;
    scrollMemoryRef.current[subId] = top;
    try {
      sessionStorage.setItem(SCROLL_MEMORY_KEY, JSON.stringify(scrollMemoryRef.current));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const scrollContainerTo = useCallback((top: number, behavior: ScrollBehavior) => {
    const container = getScrollContainer(pageRef.current);
    const isViewport = container === document.documentElement || container === document.body;
    if (isViewport) window.scrollTo({ top, behavior });
    else container.scrollTo({ top, behavior });
  }, []);

  // Bogus ?article= → notice banner + strip the bad param.
  useEffect(() => {
    if (articleParam && !findSubcategoryById(articleParam)) {
      setBogusArticle(articleParam);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("article");
          return next;
        },
        { replace: true },
      );
    }
  }, [articleParam, setSearchParams]);

  // Sync state if URL query param changes externally (Back/Forward, deep links)
  useEffect(() => {
    if (articleParam && findSubcategoryById(articleParam) && articleParam !== activeSubId) {
      saveScrollPosition(activeSubIdRef.current);
      navIntentRef.current = { mode: "restore", focus: true };
      setActiveSubId(articleParam);
      setActiveHeadingId("");
      setProgress(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleParam]);

  // Honour incoming ?q= after mount / on external changes.
  useEffect(() => {
    if (qParam === null) {
      if (lastQWrittenRef.current === "") setQuery("");
      return;
    }
    if (qParam !== query && qParam !== lastQWrittenRef.current) {
      setQuery(qParam);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qParam]);

  // Debounced query → URL ?q= (replace, so typing doesn't flood history)
  useEffect(() => {
    if (qWriteTimerRef.current) clearTimeout(qWriteTimerRef.current);
    qWriteTimerRef.current = setTimeout(() => {
      lastQWrittenRef.current = query;
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (query) next.set("q", query);
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    }, 300);
    return () => {
      if (qWriteTimerRef.current) clearTimeout(qWriteTimerRef.current);
    };
  }, [query, setSearchParams]);

  // Click-outside and Escape listener for category dropdown
  useEffect(() => {
    if (!isDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isDropdownOpen]);

  const closeDropdown = useCallback((returnFocus: boolean) => {
    setIsDropdownOpen(false);
    if (returnFocus) dropdownTriggerRef.current?.focus();
  }, []);

  const onDropdownMenuKeyDown = (e: React.KeyboardEvent) => {
    const menu = dropdownRef.current?.querySelector<HTMLElement>(".docs-category-dropdown__menu");
    const items = menu
      ? Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="option"]'))
      : [];
    if (e.key === "Escape") {
      e.preventDefault();
      closeDropdown(true);
      return;
    }
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      items[Math.min(items.length - 1, Math.max(0, index) + 1)].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[Math.max(0, index - 1)].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1].focus();
    }
    // Enter/Space activate the focused native <button> option as usual.
  };

  const onDropdownTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && isDropdownOpen) {
      e.preventDefault();
      closeDropdown(true);
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !isDropdownOpen) {
      e.preventDefault();
      setIsDropdownOpen(true);
      requestAnimationFrame(() => {
        const first = dropdownRef.current?.querySelector<HTMLButtonElement>('[role="option"]');
        first?.focus();
      });
    }
  };

  // ── Translation Helpers ──────────────────────────────────────────────────

  const getSubTitle = useCallback(
    (sub: DocSubcategory): string => {
      const key = `docs.${sub.id}.title`;
      const val = t(key);
      return val && val !== key ? val : sub.title;
    },
    [t]
  );

  // Article bodies live ONLY in the locale packs (`docs.<id>.body`);
  // `translate()` falls back to English when the locale lacks the key.
  const getSubBody = useCallback(
    (sub: DocSubcategory): string => {
      const key = `docs.${sub.id}.body`;
      const val = t(key);
      return val && val !== key ? val : "";
    },
    [t]
  );

  const getCatTitle = useCallback(
    (cat: DocCategory): string => {
      const key = `docs.cat.${cat.id}`;
      const val = t(key);
      return val && val !== key ? val : cat.title;
    },
    [t]
  );

  const getCardTitle = useCallback(
    (card: QuickStartCard): string => {
      const val = t(card.titleKey);
      return val && val !== card.titleKey ? val : card.defaultTitle;
    },
    [t]
  );

  const getCardDesc = useCallback(
    (card: QuickStartCard): string => {
      const val = t(card.descKey);
      return val && val !== card.descKey ? val : card.defaultDesc;
    },
    [t]
  );

  const getCardBadge = useCallback(
    (card: QuickStartCard): string => {
      switch (card.badge.toLowerCase()) {
        case "core":
          return t("docs.badge.core");
        case "setup":
          return t("docs.badge.setup");
        case "stores":
          return t("docs.cat.integrations");
        case "reference":
          return t("docs.badge.reference");
        case "help":
          return t("docs.cat.reference");
        default:
          return card.badge;
      }
    },
    [t]
  );

  const getSubSummary = useCallback(
    (sub: DocSubcategory): string => {
      const body = getSubBody(sub);
      if (body) {
        const firstPara = body
          .split("\n\n")
          .map((s) => s.trim())
          .find((p) => p && !p.startsWith("#"));
        if (firstPara) {
          const cleaned = firstPara.replace(/[*_#`[\]()!>]/g, "").trim();
          if (cleaned) {
            return cleaned.length > 150 ? `${cleaned.slice(0, 150)}…` : cleaned;
          }
        }
      }
      return sub.summary;
    },
    [getSubBody]
  );

  const getBadgeLabel = useCallback(
    (badge: DocBadgeType): string => {
      switch (badge) {
        case "core":
          return t("docs.badge.core");
        case "setup":
          return t("docs.badge.setup");
        case "guide":
          return t("docs.badge.guide");
        case "proTip":
          return t("docs.badge.proTip");
        case "linux":
          return t("docs.badge.linux");
        case "reference":
          return t("docs.badge.reference");
      }
    },
    [t]
  );

  // Active subcategory & parent category
  const activeSub = useMemo<DocSubcategory>(() => {
    return findSubcategoryById(activeSubId) || ALL_SUBCATEGORIES[0];
  }, [activeSubId]);

  const activeCategory = useMemo<DocCategory>(() => {
    return findCategoryBySubId(activeSub.id) || DOC_CATEGORIES[0];
  }, [activeSub]);

  const selectedCategory = useMemo<DocCategory | null>(() => {
    return selectedCategoryFilter
      ? DOC_CATEGORIES.find((c) => c.id === selectedCategoryFilter) || null
      : null;
  }, [selectedCategoryFilter]);

  useEffect(() => {
    if (activeCategory) {
      setExpandedCategories((prev) => {
        if (!prev.has(activeCategory.id)) {
          const next = new Set(prev);
          next.add(activeCategory.id);
          return next;
        }
        return prev;
      });
    }
  }, [activeCategory]);

  const activeBody = useMemo(() => getSubBody(activeSub), [activeSub, getSubBody]);

  const inPageHeadings = useMemo<InPageHeading[]>(() => {
    return extractHeadings(activeBody);
  }, [activeBody]);

  const totalReadMinutes = useMemo(() => {
    return ALL_SUBCATEGORIES.reduce((acc, sub) => acc + docReadMinutes(getSubBody(sub)), 0);
  }, [getSubBody]);

  // "Not translated yet" — localized dictionary lacks docs.<id>.body while en has it.
  const activeIsEnglishFallback = useMemo(() => {
    if (language === "en") return false;
    const key = `docs.${activeSub.id}.body`;
    const english = translate(key, "en");
    if (!english || english === key) return false;
    return translate(key, language) === english;
  }, [activeSub.id, language]);

  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = deferredQuery.trim().toLowerCase();
  const queryForExcerpt = deferredQuery.trim();

  const searchIndex = useMemo(
    () =>
      ALL_SUBCATEGORIES.map((sub) => {
        const cat = findCategoryBySubId(sub.id);
        const body = getSubBody(sub);
        return {
          sub,
          categoryId: sub.categoryId,
          body,
          bodyLower: body.toLowerCase(),
          title: getSubTitle(sub),
          summary: getSubSummary(sub),
          keywords: sub.keywords.join(" "),
          catTitle: cat ? getCatTitle(cat) : "",
        };
      }),
    [getSubTitle, getSubSummary, getSubBody, getCatTitle],
  );

  // Ranked search via the palette fuzzy scorer: title > summary/keywords > body.
  const searchResults = useMemo(() => {
    if (!normalizedQuery) return [];
    const scored: { sub: DocSubcategory; score: number }[] = [];
    for (const entry of searchIndex) {
      if (selectedCategoryFilter && entry.categoryId !== selectedCategoryFilter) continue;
      const titleScore = scoreMatch(queryForExcerpt, entry.title);
      const metaScore = scoreMatch(queryForExcerpt, entry.summary, [
        entry.keywords,
        entry.catTitle,
      ]);
      let score = -1;
      if (titleScore >= 0) score = 1000 + titleScore;
      else if (metaScore >= 0) score = 500 + metaScore;
      else if (entry.bodyLower.includes(normalizedQuery)) score = 220;
      if (score >= 0) scored.push({ sub: entry.sub, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((s) => s.sub);
  }, [normalizedQuery, queryForExcerpt, selectedCategoryFilter, searchIndex]);

  const currentIndex = ALL_SUBCATEGORIES.findIndex((s) => s.id === activeSub.id);
  const prevSub = currentIndex > 0 ? ALL_SUBCATEGORIES[currentIndex - 1] : null;
  const nextSub =
    currentIndex >= 0 && currentIndex < ALL_SUBCATEGORIES.length - 1
      ? ALL_SUBCATEGORIES[currentIndex + 1]
      : null;

  const relatedSubs = useMemo(() => {
    if (!activeSub.relatedIds?.length) return [];
    return activeSub.relatedIds
      .map(findSubcategoryById)
      .filter((s): s is DocSubcategory => s !== undefined);
  }, [activeSub]);

  // ── Recents / bookmarks / reading prefs persistence ─────────────────────
  useEffect(() => {
    setRecents((prev) => {
      const next = [activeSubId, ...prev.filter((id) => id !== activeSubId)].slice(0, 5);
      try {
        localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, [activeSubId]);

  useEffect(() => {
    try {
      localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(bookmarks));
    } catch {
      /* ignore */
    }
  }, [bookmarks]);

  useEffect(() => {
    try {
      localStorage.setItem(READING_PREFS_KEY, JSON.stringify(readingPrefs));
    } catch {
      /* ignore */
    }
  }, [readingPrefs]);

  const isBookmarked = bookmarks.includes(activeSubId);
  const toggleBookmark = useCallback(() => {
    setBookmarks((prev) =>
      prev.includes(activeSubIdRef.current)
        ? prev.filter((id) => id !== activeSubIdRef.current)
        : [activeSubIdRef.current, ...prev],
    );
  }, []);

  // Navigate to a specific subcategory — PUSH so Back walks articles.
  const selectSubcategory = useCallback(
    (subId: string) => {
      saveScrollPosition(activeSubIdRef.current);
      navIntentRef.current = { mode: "restore", focus: true };
      setActiveSubId(subId);
      setQuery("");
      setActiveHeadingId("");
      setProgress(0);
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("article", subId);
          next.delete("q");
          next.delete("h");
          return next;
        },
        { replace: false },
      );
    },
    [saveScrollPosition, setSearchParams]
  );

  // Post-switch effects: scroll restore / heading deep-link, focus, title, announce.
  useLayoutEffect(() => {
    const isFirst = firstRenderRef.current;
    firstRenderRef.current = false;
    const intent = navIntentRef.current;
    const headingId = !isFirst && hParam ? hParam : intent.mode === "heading" ? intent.headingId : undefined;
    const targetHeading = headingId || (isFirst ? hParam ?? undefined : undefined);

    const run = () => {
      if (targetHeading) {
        // Heading wins over scroll memory.
        const el = document.getElementById(targetHeading);
        try {
          if (el) {
            setActiveHeadingId(targetHeading);
            el.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
          }
        } catch {
          /* deep-link scroll is best-effort */
        }
      } else if (!isFirst && intent.mode === "restore") {
        const saved = scrollMemoryRef.current[activeSub.id];
        scrollContainerTo(saved ?? 0, "auto");
      } else if (!isFirst) {
        scrollContainerTo(0, scrollBehavior());
      }
    };
    run();
    const raf = requestAnimationFrame(run);

    const title = getSubTitle(activeSub);
    document.title = `${title} | GameIndex`;
    setAnnouncement(title);

    if (!isFirst && intent.focus && !targetHeading) {
      articleTitleRef.current?.focus({ preventScroll: true });
    }
    navIntentRef.current = { mode: "top", focus: false };
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSubId]);

  // Jump to in-page heading
  const scrollToHeading = useCallback((headingId: string) => {
    const target = document.getElementById(headingId);
    if (!target) return;

    isScrollingRef.current = true;
    setActiveHeadingId(headingId);

    const container = getScrollContainer(pageRef.current);
    const isViewport = container === document.documentElement || container === document.body;

    if (!isViewport && container) {
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const targetScroll = container.scrollTop + (targetRect.top - containerRect.top) - 24;
      container.scrollTo({ top: targetScroll, behavior: scrollBehavior() });
    } else {
      target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    }

    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("article", activeSubIdRef.current);
        next.set("h", headingId);
        return next;
      },
      { replace: true },
    );

    setTimeout(() => {
      isScrollingRef.current = false;
    }, 700);
  }, [setSearchParams]);

  // Scroll-spy for in-page TOC
  useEffect(() => {
    if (!inPageHeadings.length) return;
    const container = getScrollContainer(pageRef.current);
    const isViewport = container === document.documentElement || container === document.body;

    const headingEls = inPageHeadings
      .map((h) => document.getElementById(h.id))
      .filter((el): el is HTMLElement => el !== null);

    if (!headingEls.length || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (isScrollingRef.current) return;
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) {
          setActiveHeadingId(visible[0].target.id);
        }
      },
      {
        root: isViewport ? null : container,
        rootMargin: "-10% 0px -70% 0px",
        threshold: 0,
      }
    );

    headingEls.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [inPageHeadings, activeSubId]);

  // Scroll listener: back-to-top, progress bar, throttled scroll-memory save
  useEffect(() => {
    const container = getScrollContainer(pageRef.current);
    const isViewport = container === document.documentElement || container === document.body;
    const targetEl = isViewport ? window : container;

    const onScroll = () => {
      const top = isViewport ? window.scrollY : container.scrollTop;
      setShowTop(top > 600);
      const scrollHeight = isViewport
        ? document.documentElement.scrollHeight
        : container.scrollHeight;
      const clientHeight = isViewport ? window.innerHeight : container.clientHeight;
      const max = Math.max(1, scrollHeight - clientHeight);
      setProgress(Math.min(100, Math.max(0, (top / max) * 100)));
      const now = Date.now();
      if (now - lastScrollSaveRef.current > 600) {
        lastScrollSaveRef.current = now;
        saveScrollPosition(activeSubIdRef.current);
      }
    };

    targetEl.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      targetEl.removeEventListener("scroll", onScroll);
      saveScrollPosition(activeSubIdRef.current);
    };
  }, [saveScrollPosition]);

  const scrollToTop = useCallback(() => {
    scrollContainerTo(0, scrollBehavior());
  }, [scrollContainerTo]);

  // Global hotkeys: "/" focuses search, "Escape" clears it
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']") ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      ) {
        return;
      }
      if (e.key === "/") {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === "Escape") {
        setQuery("");
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Copy direct article anchor link (includes &h= when a heading is active)
  const handleCopyLink = useCallback(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("article", activeSub.id);
    if (activeHeadingId) url.searchParams.set("h", activeHeadingId);
    const markCopied = () => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2200);
    };
    const write = navigator?.clipboard?.writeText;
    if (write) {
      write.call(navigator.clipboard, url.toString()).then(markCopied).catch(() => {
        toast?.showToast(t("sidebar.copyFailed"), "error");
      });
    } else {
      markCopied();
    }
  }, [activeSub.id, activeHeadingId, toast, t]);

  // Copy article plain text
  const handleCopyArticleText = useCallback(() => {
    const write = navigator?.clipboard?.writeText;
    if (!write) {
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2200);
      return;
    }
    write.call(navigator.clipboard, activeBody).then(() => {
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2200);
    }).catch(() => {
      toast?.showToast(t("sidebar.copyFailed"), "error");
    });
  }, [activeBody, toast, t]);

  const toggleCategory = useCallback((catId: string) => {
    setExpandedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      return next;
    });
  }, []);

  const toggleAllCategories = useCallback(() => {
    if (expandedCategories.size === DOC_CATEGORIES.length) {
      setExpandedCategories(new Set());
    } else {
      setExpandedCategories(new Set(DOC_CATEGORIES.map((c) => c.id)));
    }
  }, [expandedCategories.size]);

  // Selecting a category FILTERS results — it never auto-navigates.
  const handleSelectCategory = useCallback(
    (catId: string | null) => {
      setSelectedCategoryFilter(catId);
      closeDropdown(true);
      if (catId) {
        setExpandedCategories((prev) => {
          const next = new Set(prev);
          next.add(catId);
          return next;
        });
      }
    },
    [closeDropdown]
  );

  const ActiveIcon = activeSub.icon;
  const TriggerIcon = selectedCategory ? selectedCategory.icon : Layers;
  const recentSubs = recents
    .map(findSubcategoryById)
    .filter((s): s is DocSubcategory => s !== undefined);
  const bookmarkSubs = bookmarks
    .map(findSubcategoryById)
    .filter((s): s is DocSubcategory => s !== undefined);

  return (
    <div className="docs-page" ref={pageRef} aria-busy={switching || undefined}>
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
      {switching && (
        <div className="docs-switching-veil" role="status">
          <span>Loading translation…</span>
        </div>
      )}
      {/* ── Hero Section ─────────────────────────────────────────────────── */}
      <header className="docs-hero">
        <div className="docs-hero__backdrop" aria-hidden>
          <div className="docs-hero__glow" />
          <div className="docs-hero__grid" />
        </div>

        <div className="docs-hero__main">
          <div className="docs-hero__icon">
            <BookOpen aria-hidden />
          </div>
          <div className="docs-hero__text">
            <span className="brand-eyebrow">{t("nav.docs")}</span>
            <h1 className="docs-hero__title">{t("docs.title")}</h1>
            <p className="docs-hero__subtitle">{t("docs.subtitle")}</p>
            <div className="docs-hero__stats">
              <span className="docs-stat-pill">
                <Layers aria-hidden />
                {t("docs.statCategories", { count: DOC_CATEGORIES.length })}
              </span>
              <span className="docs-stat-pill">
                <Sparkles aria-hidden />
                {t("docs.statSections", { count: ALL_SUBCATEGORIES.length })}
              </span>
              <span className="docs-stat-pill">
                <Clock aria-hidden />
                {t("docs.statRead", { min: totalReadMinutes })}
              </span>
            </div>
          </div>
        </div>

        <div className="docs-hero__search-wrap">
          <div className="docs-hero__search-row">
            <div className="docs-hero__search">
              <Search className="docs-search__icon" aria-hidden />
              <input
                ref={searchInputRef}
                type="search"
                className="docs-search__input"
                placeholder={t("docs.searchPlaceholder")}
                aria-label={t("docs.searchPlaceholder")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="docs-search__clear"
                  onClick={() => setQuery("")}
                  aria-label={t("docs.searchClear")}
                >
                  <X aria-hidden />
                </button>
              )}
              <kbd className="docs-search__hint" aria-hidden>
                /
              </kbd>
            </div>

            {/* Categories Dropdown */}
            <div className="docs-category-dropdown" ref={dropdownRef}>
              <button
                type="button"
                ref={dropdownTriggerRef}
                className={`docs-category-dropdown__trigger${
                  isDropdownOpen ? " docs-category-dropdown__trigger--open" : ""
                }${selectedCategory ? " docs-category-dropdown__trigger--selected" : ""}`}
                onClick={() => setIsDropdownOpen((prev) => !prev)}
                onKeyDown={onDropdownTriggerKeyDown}
                aria-expanded={isDropdownOpen}
                aria-haspopup="listbox"
                aria-label={t("docs.categoryDropdownLabel")}
              >
                <span className="docs-category-dropdown__trigger-left">
                  <TriggerIcon className="docs-category-dropdown__trigger-icon" aria-hidden />
                  <span className="docs-category-dropdown__trigger-label">
                    {selectedCategory ? getCatTitle(selectedCategory) : t("docs.allCategories")}
                  </span>
                </span>
                <span className="docs-category-dropdown__trigger-right">
                  <span className="docs-category-dropdown__count">
                    {selectedCategory
                      ? selectedCategory.subcategories.length
                      : ALL_SUBCATEGORIES.length}
                  </span>
                  <ChevronDown
                    className={`docs-category-dropdown__chevron${
                      isDropdownOpen ? " docs-category-dropdown__chevron--rotated" : ""
                    }`}
                    aria-hidden
                  />
                </span>
              </button>

              {isDropdownOpen && (
                <div
                  className="docs-category-dropdown__menu"
                  role="listbox"
                  onKeyDown={onDropdownMenuKeyDown}
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected={selectedCategoryFilter === null}
                    className={`docs-category-dropdown__item${
                      selectedCategoryFilter === null
                        ? " docs-category-dropdown__item--active"
                        : ""
                    }`}
                    onClick={() => handleSelectCategory(null)}
                  >
                    <span className="docs-category-dropdown__item-left">
                      <Layers className="docs-category-dropdown__item-icon" aria-hidden />
                      <span className="docs-category-dropdown__item-title">
                        {t("docs.allCategories")}
                      </span>
                    </span>
                    <span className="docs-category-dropdown__item-right">
                      <span className="docs-category-dropdown__item-count">
                        {ALL_SUBCATEGORIES.length}
                      </span>
                      {selectedCategoryFilter === null && (
                        <Check
                          className="docs-category-dropdown__item-check"
                          aria-hidden
                        />
                      )}
                    </span>
                  </button>

                  <div className="docs-category-dropdown__divider" />

                  {DOC_CATEGORIES.map((cat) => {
                    const ItemIcon = cat.icon;
                    const isSelected = selectedCategoryFilter === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className={`docs-category-dropdown__item${
                          isSelected ? " docs-category-dropdown__item--active" : ""
                        }`}
                        onClick={() => handleSelectCategory(cat.id)}
                      >
                        <span className="docs-category-dropdown__item-left">
                          <ItemIcon
                            className="docs-category-dropdown__item-icon"
                            aria-hidden
                          />
                          <span className="docs-category-dropdown__item-title">
                            {getCatTitle(cat)}
                          </span>
                        </span>
                        <span className="docs-category-dropdown__item-right">
                          <span className="docs-category-dropdown__item-count">
                            {cat.subcategories.length}
                          </span>
                          {isSelected && (
                            <Check
                              className="docs-category-dropdown__item-check"
                              aria-hidden
                            />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {!normalizedQuery && (
          <div className="docs-quickstart">
            <div className="docs-quickstart__header">
              <span className="docs-quickstart__title">
                <Sparkles aria-hidden />
                {t("docs.quickStart")}
              </span>
            </div>
            <div className="docs-quickstart__grid">
              {QUICK_START_CARDS.map((card) => {
                const CardIcon = card.icon;
                return (
                  <button
                    key={card.id}
                    type="button"
                    className="docs-quickcard"
                    onClick={() => selectSubcategory(card.subcategoryId)}
                  >
                    <div className="docs-quickcard__top">
                      <span className="docs-quickcard__icon" aria-hidden>
                        <CardIcon />
                      </span>
                      <span className="docs-quickcard__badge">{getCardBadge(card)}</span>
                    </div>
                    <h2 className="docs-quickcard__title">{getCardTitle(card)}</h2>
                    <p className="docs-quickcard__desc">{getCardDesc(card)}</p>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </header>

      {bogusArticle && (
        <div className="docs-notice" role="alert">
          <span>Topic not found: “{bogusArticle}”. Showing the welcome article instead.</span>
          <button
            type="button"
            className="docs-action-btn"
            onClick={() => setBogusArticle(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="docs-layout">
        <aside className="docs-sidebar" aria-label={t("docs.toc")}>
          <div className="docs-sidebar__header">
            <span className="docs-sidebar__title">{t("docs.toc")}</span>
            <button
              type="button"
              className="docs-sidebar__toggle-all"
              onClick={toggleAllCategories}
            >
              {expandedCategories.size === DOC_CATEGORIES.length
                ? t("docs.collapseAll")
                : t("docs.expandAll")}
            </button>
          </div>

          {DOC_CATEGORIES.map((cat) => {
            const CatIcon = cat.icon;
            const isExpanded = expandedCategories.has(cat.id);
            const containsActive = cat.subcategories.some((s) => s.id === activeSub.id);

            return (
              <div className="docs-category-group" key={cat.id}>
                <button
                  type="button"
                  className={`docs-category-head${
                    isExpanded ? " docs-category-head--expanded" : ""
                  }${containsActive ? " docs-category-head--has-active" : ""}`}
                  onClick={() => toggleCategory(cat.id)}
                  aria-expanded={isExpanded}
                >
                  <span className="docs-category-head__icon" aria-hidden>
                    <CatIcon />
                  </span>
                  <span className="docs-category-head__title">{getCatTitle(cat)}</span>
                  <span className="docs-category-head__count">
                    {cat.subcategories.length}
                  </span>
                  <span className="docs-category-head__chevron" aria-hidden>
                    <ChevronRight />
                  </span>
                </button>

                {isExpanded && (
                  <ul className="docs-category-items">
                    {cat.subcategories.map((sub) => {
                      const isItemActive = activeSub.id === sub.id && !normalizedQuery;
                      return (
                        <li key={sub.id}>
                          <button
                            type="button"
                            className={`docs-subitem-link${
                              isItemActive ? " docs-subitem-link--active" : ""
                            }`}
                            onClick={() => selectSubcategory(sub.id)}
                            aria-current={isItemActive ? "true" : undefined}
                            ref={isItemActive ? activeSidebarItemRef : undefined}
                          >
                            <span className="docs-subitem-link__label">
                              {getSubTitle(sub)}
                            </span>
                            <span
                              className={`docs-subitem-badge docs-subitem-badge--${sub.badge}`}
                            >
                              {getBadgeLabel(sub.badge)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </aside>

        <section className="docs-content" aria-label={t("docs.title")}>
          {normalizedQuery ? (
            <div className="docs-search-mode">
              <div className="docs-search-mode__summary" role="status">
                <span>
                  {t("docs.results", {
                    shown: searchResults.length,
                    total: ALL_SUBCATEGORIES.length,
                  })}
                </span>
                <button
                  type="button"
                  className="docs-action-btn"
                  onClick={() => setQuery("")}
                >
                  {t("docs.searchClear")}
                </button>
              </div>

              {searchResults.length === 0 ? (
                <div className="docs-empty">
                  <Search aria-hidden />
                  <h2>{t("docs.noResults", { query })}</h2>
                  <p>{t("docs.noResultsHint")}</p>
                </div>
              ) : (
                <div className="docs-search-mode__grid">
                  {searchResults.map((sub) => {
                    const cat = findCategoryBySubId(sub.id);
                    const entry = searchIndex.find((e) => e.sub.id === sub.id);
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        className="docs-search-card"
                        aria-label={getSubTitle(sub)}
                        onClick={() => selectSubcategory(sub.id)}
                      >
                        <span className="docs-search-card__top">
                          <span className="docs-search-card__cat">
                            {cat ? getCatTitle(cat) : ""}
                          </span>
                          <span
                            className={`docs-subitem-badge docs-subitem-badge--${sub.badge}`}
                          >
                            {getBadgeLabel(sub.badge)}
                          </span>
                        </span>
                        <span className="docs-search-card__title">{getSubTitle(sub)}</span>
                        <span className="docs-search-card__summary">
                          {entry ? highlightedExcerpt(entry.body, queryForExcerpt) : getSubSummary(sub)}
                        </span>
                        <span className="docs-search-card__tags">
                          {sub.keywords.slice(0, 5).map((kw) => (
                            <span key={kw} className="docs-search-tag">
                              #{kw}
                            </span>
                          ))}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Compact TOC substitute — visible ≤1340px where the rail vanishes */}
              {inPageHeadings.length > 0 && (
                <div className="docs-toc-chips" aria-label={t("docs.onThisPage")}>
                  {inPageHeadings.map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      className={`docs-toc-chip${
                        activeHeadingId === h.id ? " docs-toc-chip--active" : ""
                      }`}
                      onClick={() => scrollToHeading(h.id)}
                    >
                      {h.title}
                    </button>
                  ))}
                </div>
              )}

              {!normalizedQuery && recentSubs.length > 0 && (
                <div className="docs-recents">
                  <span className="docs-recents__label">Continue reading</span>
                  <div className="docs-recents__chips">
                    {recentSubs.map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        className="docs-recents__chip"
                        onClick={() => selectSubcategory(sub.id)}
                      >
                        {getSubTitle(sub)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {bookmarkSubs.length > 0 && (
                <div className="docs-bookmarks-row">
                  <span className="docs-recents__label">Bookmarks</span>
                  <div className="docs-recents__chips">
                    {bookmarkSubs.map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        className="docs-recents__chip"
                        onClick={() => selectSubcategory(sub.id)}
                      >
                        {getSubTitle(sub)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <article
                className={`docs-article docs-article--font-${readingPrefs.fontSize}${
                  readingPrefs.comfortable ? " docs-article--comfortable" : ""
                }`}
                id={`article-${activeSub.id}`}
                ref={articleRef}
              >
                <div className="docs-progress" aria-hidden>
                  <span style={{ width: `${progress}%` }} />
                </div>

                <nav className="docs-breadcrumbs" aria-label={t("docs.breadcrumb")}>
                  <button
                    type="button"
                    className="docs-breadcrumb-btn"
                    onClick={() => selectSubcategory("welcome")}
                  >
                    {t("docs.title")}
                  </button>
                  <span className="docs-breadcrumbs__sep">/</span>
                  <span>{getCatTitle(activeCategory)}</span>
                  <span className="docs-breadcrumbs__sep">/</span>
                  <span className="docs-breadcrumbs__current">{getSubTitle(activeSub)}</span>
                </nav>

                <header className="docs-article__head">
                  <div className="docs-article__title-row">
                    <div className="docs-article__title-wrap">
                      <div className="docs-article__icon" aria-hidden>
                        <ActiveIcon />
                      </div>
                      <div>
                        <h2
                          className="docs-article__title"
                          ref={articleTitleRef}
                          tabIndex={-1}
                        >
                          {getSubTitle(activeSub)}
                        </h2>
                      </div>
                    </div>

                    <div className="docs-article__actions">
                      <button
                        type="button"
                        className={`docs-action-btn${
                          isBookmarked ? " docs-action-btn--bookmarked" : ""
                        }`}
                        onClick={toggleBookmark}
                        aria-pressed={isBookmarked}
                        title={isBookmarked ? "Remove bookmark" : "Bookmark this article"}
                      >
                        <Bookmark aria-hidden fill={isBookmarked ? "currentColor" : "none"} />
                        <span>{isBookmarked ? "Bookmarked" : "Bookmark"}</span>
                      </button>
                      <button
                        type="button"
                        className={`docs-action-btn${
                          copiedText ? " docs-action-btn--copied" : ""
                        }`}
                        onClick={handleCopyArticleText}
                        title="Copy article text"
                      >
                        <FileText aria-hidden />
                        <span>{copiedText ? "Copied" : "Copy article text"}</span>
                      </button>
                      <button
                        type="button"
                        className={`docs-action-btn${
                          copiedLink ? " docs-action-btn--copied" : ""
                        }`}
                        onClick={handleCopyLink}
                        title={t("docs.copyLink")}
                      >
                        {copiedLink ? (
                          <>
                            <Check aria-hidden />
                            <span>{t("docs.linkCopied")}</span>
                          </>
                        ) : (
                          <>
                            <Share2 aria-hidden />
                            <span>{t("docs.copyLink")}</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="docs-article__meta-row">
                    <span
                      className={`docs-subitem-badge docs-subitem-badge--${activeSub.badge}`}
                    >
                      {getBadgeLabel(activeSub.badge)}
                    </span>
                    <span className="docs-meta-badge">
                      <Clock aria-hidden />
                      {t("docs.readTime", { min: docReadMinutes(activeBody) })}
                    </span>
                    <span className="docs-meta-badge">
                      <Layers aria-hidden />
                      {getCatTitle(activeCategory)}
                    </span>
                    {activeIsEnglishFallback && (
                      <span className="docs-untranslated-badge">
                        Not translated yet — showing English
                      </span>
                    )}
                  </div>

                  <div className="docs-reading-prefs" aria-label="Reading preferences">
                    <span className="docs-reading-prefs__label">Text size</span>
                    {(["s", "m", "l"] as ReadingFontSize[]).map((size) => (
                      <button
                        key={size}
                        type="button"
                        className={`docs-reading-prefs__btn${
                          readingPrefs.fontSize === size ? " docs-reading-prefs__btn--active" : ""
                        }`}
                        aria-pressed={readingPrefs.fontSize === size}
                        onClick={() =>
                          setReadingPrefs((prev) => ({ ...prev, fontSize: size }))
                        }
                      >
                        {size.toUpperCase()}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={`docs-reading-prefs__btn${
                        readingPrefs.comfortable ? " docs-reading-prefs__btn--active" : ""
                      }`}
                      aria-pressed={readingPrefs.comfortable}
                      onClick={() =>
                        setReadingPrefs((prev) => ({ ...prev, comfortable: !prev.comfortable }))
                      }
                    >
                      Comfortable width
                    </button>
                  </div>
                </header>

                <div className="docs-article__prose">
                  <DocBody text={activeBody} locale={language} navigate={navigate} />
                </div>

                {relatedSubs.length > 0 && (
                  <div className="docs-related">
                    <h3 className="docs-related__title">{t("docs.relatedTopics")}</h3>
                    <div className="docs-related__grid">
                      {relatedSubs.map((rel) => {
                        const RelIcon = rel.icon;
                        const relCat = findCategoryBySubId(rel.id);
                        return (
                          <button
                            key={rel.id}
                            type="button"
                            className="docs-related-card"
                            onClick={() => selectSubcategory(rel.id)}
                          >
                            <span className="docs-related-card__icon" aria-hidden>
                              <RelIcon />
                            </span>
                            <div className="docs-related-card__text">
                              <p className="docs-related-card__name">{getSubTitle(rel)}</p>
                              <span className="docs-related-card__cat">
                                {relCat ? getCatTitle(relCat) : ""}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <nav className="docs-article__nav" aria-label={t("docs.articleNav")}>
                  {prevSub ? (
                    <button
                      type="button"
                      className="docs-navbtn docs-navbtn--prev"
                      onClick={() => selectSubcategory(prevSub.id)}
                    >
                      <ChevronLeft aria-hidden />
                      <span>
                        <em>{t("docs.prev")}</em>
                        <strong>{getSubTitle(prevSub)}</strong>
                      </span>
                    </button>
                  ) : (
                    <span className="docs-navbtn docs-navbtn--ghost" aria-hidden />
                  )}

                  {nextSub && (
                    <button
                      type="button"
                      className="docs-navbtn docs-navbtn--next"
                      onClick={() => selectSubcategory(nextSub.id)}
                    >
                      <span>
                        <em>{t("docs.next")}</em>
                        <strong>{getSubTitle(nextSub)}</strong>
                      </span>
                      <ChevronRight aria-hidden />
                    </button>
                  )}
                </nav>
              </article>
            </>
          )}
        </section>

        {!normalizedQuery && inPageHeadings.length > 0 && (
          <aside className="docs-toc-inpage" aria-label={t("docs.onThisPage")}>
            <span className="docs-toc-inpage__title">{t("docs.onThisPage")}</span>
            <ul className="docs-toc-inpage__list">
              {inPageHeadings.map((h) => {
                const isActive = activeHeadingId === h.id;
                return (
                  <li
                    key={h.id}
                    className={`docs-toc-inpage__item docs-toc-inpage__item--level${h.level}`}
                  >
                    <button
                      type="button"
                      className={`docs-toc-inpage__link${
                        isActive ? " docs-toc-inpage__link--active" : ""
                      }`}
                      onClick={() => scrollToHeading(h.id)}
                    >
                      {h.title}
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}
      </div>

      {showTop && (
        <button
          type="button"
          className="docs-top"
          onClick={scrollToTop}
          aria-label={t("docs.backToTop")}
          title={t("docs.backToTop")}
        >
          <ArrowUp aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * Route entry point. The guide strings (`docs.*`) ship in a per-locale
 * pack rather than the base dictionary, so hold the page until the active
 * language's pack has merged — otherwise the first frame renders raw keys.
 * On a later language switch the previous article stays mounted behind a
 * veil (`switching`) so scroll/search/category state survives.
 */
export default function DocsPage() {
  const { ready, switching } = useDocsDictionary();
  const [everReady, setEverReady] = useState(false);
  useEffect(() => {
    if (ready) setEverReady(true);
  }, [ready]);
  if (!ready && !everReady) return null;
  return <DocsPageContent switching={switching} />;
}
