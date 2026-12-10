import type { Dispatch, SetStateAction } from "react";
import { EyeOff, Gamepad2, Heart, Library, Timer, Users } from "lucide-react";
import type {
  DealsToolbarFilter,
  DealsToolbarToggle,
} from "../../components/deals/DealsToolbar";
import {
  DEAL_DISCOUNTS,
  DEAL_STORES,
  DEFAULT_DEAL_FILTERS,
  DEFAULT_GIVEAWAY_FILTERS,
  DEFAULT_GP_FILTERS,
  DEFAULT_PLAYTESTER_FILTERS,
  GP_CATEGORIES,
  GP_CATEGORY_KEYS,
  GP_PLATFORMS,
  GP_REGIONS,
  type DealsFiltersState,
  type GamePassFiltersState,
  type GiveawaysFiltersState,
  type PlaytesterFiltersState,
} from "./dealsConstants";
import {
  DEFAULT_ITCH_FILTERS,
  ITCH_CATEGORIES,
  ITCH_PLATFORMS,
  ITCH_PRICES,
  ITCH_SORTS,
  type ItchFiltersState,
} from "./itchConstants";
import {
  WEBGAMES_ALL_SORTS,
  WEBGAMES_FACETS,
  defaultAllWebGamesFilters,
  defaultWebGamesFilters,
  type WebGamesFiltersState,
} from "./webgamesConstants";
import { WEB_GAME_SOURCES, type WebGameSource } from "../../types/webgames";

type Translate = (key: string, vars?: Record<string, unknown>) => string;
type Setter<T> = Dispatch<SetStateAction<T>>;

export interface DealsTabToolbar {
  searchPlaceholder: string;
  sort: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (value: string) => void;
  };
  filters: DealsToolbarFilter[];
  toggles: DealsToolbarToggle[];
  onReset: () => void;
}

/**
 * Per-tab toolbar descriptions.
 *
 * Each source builds the same control band from a declarative list, so adding a
 * filter is a data change instead of another copy of the search/sort/refresh
 * markup.
 */

export function dealsToolbar(
  filters: DealsFiltersState,
  setFilters: Setter<DealsFiltersState>,
  t: Translate,
): DealsTabToolbar {
  return {
    searchPlaceholder: t("deals.searchPlaceholder"),
    sort: {
      value: filters.sortBy,
      onChange: (value) =>
        setFilters((prev) => ({ ...prev, sortBy: value as DealsFiltersState["sortBy"] })),
      options: [
        { value: "discount_desc", label: t("deals.sortDiscountDesc") },
        { value: "savings_desc", label: t("deals.sortSavingsDesc") },
        { value: "price_asc", label: t("deals.sortPriceAsc") },
        { value: "price_desc", label: t("deals.sortPriceDesc") },
        { value: "title_asc", label: t("deals.sortTitleAsc") },
        { value: "title_desc", label: t("deals.sortTitleDesc") },
      ],
    },
    filters: [
      {
        id: "store",
        label: t("deals.store"),
        value: filters.store,
        neutral: "all",
        options: DEAL_STORES.map((store) => ({
          value: store.value,
          label: t(store.label),
        })),
        onChange: (value) => setFilters((prev) => ({ ...prev, store: value })),
      },
      {
        id: "discount",
        label: t("deals.minDiscount"),
        value: String(filters.minDiscount),
        neutral: "0",
        options: DEAL_DISCOUNTS.map((discount) => ({
          value: String(discount.value),
          label:
            discount.value === 0
              ? t("deals.anyDiscount")
              : t("deals.discountOrMore", { pct: discount.value }),
        })),
        onChange: (value) =>
          setFilters((prev) => ({ ...prev, minDiscount: Number(value) })),
      },
    ],
    toggles: [
      scopeToggle("wishlist", filters.wishlistOnly, t("deals.wishlistOnly"), () =>
        setFilters((prev) => ({ ...prev, wishlistOnly: !prev.wishlistOnly })),
      ),
      scopeToggle("owned", filters.hideOwned, t("deals.hideOwned"), () =>
        setFilters((prev) => ({ ...prev, hideOwned: !prev.hideOwned })),
      ),
    ],
    onReset: () => setFilters(DEFAULT_DEAL_FILTERS),
  };
}

export function gamePassToolbar(
  filters: GamePassFiltersState,
  setFilters: Setter<GamePassFiltersState>,
  t: Translate,
): DealsTabToolbar {
  return {
    searchPlaceholder: t("deals.searchGamePassPlaceholder"),
    sort: {
      value: filters.sortBy,
      onChange: (value) =>
        setFilters((prev) => ({
          ...prev,
          sortBy: value as GamePassFiltersState["sortBy"],
        })),
      options: [
        { value: "title_asc", label: t("deals.sortTitleAsc") },
        { value: "title_desc", label: t("deals.sortTitleDesc") },
        { value: "release_desc", label: t("deals.sortReleaseDesc") },
        { value: "release_asc", label: t("deals.sortReleaseAsc") },
      ],
    },
    filters: [
      {
        id: "region",
        label: t("deals.region"),
        value: filters.region,
        neutral: "US",
        options: GP_REGIONS.map((region) => ({
          value: region.code,
          label: `${t(region.label)} (${region.code})`,
        })),
        onChange: (value) => setFilters((prev) => ({ ...prev, region: value })),
      },
      {
        id: "platform",
        label: t("deals.platform"),
        value: filters.platform,
        neutral: "all",
        options: GP_PLATFORMS.map((platform) => ({
          value: platform.value,
          label: t(platform.label),
        })),
        onChange: (value) => setFilters((prev) => ({ ...prev, platform: value })),
      },
      {
        id: "category",
        label: t("deals.categories"),
        value: filters.categories[0] ?? "all",
        neutral: "all",
        options: [
          { value: "all", label: t("deals.allCategories") },
          ...GP_CATEGORIES.map((category) => ({
            value: category,
            label: t(GP_CATEGORY_KEYS[category] ?? category),
          })),
        ],
        onChange: (value) =>
          setFilters((prev) => ({
            ...prev,
            categories: value === "all" ? [] : [value],
          })),
      },
    ],
    toggles: [
      scopeToggle("wishlist", filters.wishlistOnly, t("deals.wishlistOnly"), () =>
        setFilters((prev) => ({ ...prev, wishlistOnly: !prev.wishlistOnly })),
      ),
      scopeToggle("owned", filters.hideOwned, t("deals.hideOwned"), () =>
        setFilters((prev) => ({ ...prev, hideOwned: !prev.hideOwned })),
      ),
    ],
    onReset: () => setFilters(DEFAULT_GP_FILTERS),
  };
}

export function giveawaysToolbar(
  filters: GiveawaysFiltersState,
  setFilters: Setter<GiveawaysFiltersState>,
  stores: string[],
  t: Translate,
): DealsTabToolbar {
  return {
    searchPlaceholder: t("deals.searchGiveawaysPlaceholder"),
    sort: {
      value: filters.sortBy,
      onChange: (value) =>
        setFilters((prev) => ({
          ...prev,
          sortBy: value as GiveawaysFiltersState["sortBy"],
        })),
      options: [
        { value: "expiry_asc", label: t("deals.sortExpiryAsc") },
        { value: "title_asc", label: t("deals.sortTitleAsc") },
        { value: "title_desc", label: t("deals.sortTitleDesc") },
      ],
    },
    filters: [
      {
        id: "store",
        label: t("deals.store"),
        value: filters.store,
        neutral: "all",
        options: [
          { value: "all", label: t("deals.allStores") },
          ...stores.map((store) => ({ value: store, label: store })),
        ],
        onChange: (value) => setFilters((prev) => ({ ...prev, store: value })),
      },
    ],
    toggles: [
      {
        id: "active",
        label: t("deals.activeOnly"),
        icon: <Timer size={13} aria-hidden="true" />,
        active: filters.activeOnly,
        defaultActive: true,
        onToggle: () =>
          setFilters((prev) => ({ ...prev, activeOnly: !prev.activeOnly })),
      },
      scopeToggle("wishlist", filters.wishlistOnly, t("deals.wishlistOnly"), () =>
        setFilters((prev) => ({ ...prev, wishlistOnly: !prev.wishlistOnly })),
      ),
      scopeToggle("owned", filters.hideOwned, t("deals.hideOwned"), () =>
        setFilters((prev) => ({ ...prev, hideOwned: !prev.hideOwned })),
      ),
    ],
    onReset: () => setFilters(DEFAULT_GIVEAWAY_FILTERS),
  };
}

export function playtesterToolbar(
  filters: PlaytesterFiltersState,
  setFilters: Setter<PlaytesterFiltersState>,
  facets: { platforms: string[]; genres: string[]; statuses: string[]; kinds: string[] },
  t: Translate,
): DealsTabToolbar {
  const toOptions = (values: string[], allLabel: string) => [
    { value: "all", label: allLabel },
    ...values.map((value) => ({ value, label: value })),
  ];

  return {
    searchPlaceholder: t("deals.searchPlaytesterPlaceholder"),
    sort: {
      value: filters.sortBy,
      onChange: (value) =>
        setFilters((prev) => ({
          ...prev,
          sortBy: value as PlaytesterFiltersState["sortBy"],
        })),
      options: [
        { value: "newest_desc", label: t("deals.sortNewestDesc") },
        { value: "newest_asc", label: t("deals.sortNewestAsc") },
        { value: "title_asc", label: t("deals.sortTitleAsc") },
        { value: "title_desc", label: t("deals.sortTitleDesc") },
      ],
    },
    filters: [
      {
        id: "platform",
        label: t("deals.platform"),
        value: filters.platform,
        neutral: "all",
        options: toOptions(facets.platforms, t("deals.allPlatforms")),
        onChange: (value) => setFilters((prev) => ({ ...prev, platform: value })),
      },
      {
        id: "genre",
        label: t("deals.genre"),
        value: filters.genre,
        neutral: "all",
        options: toOptions(facets.genres, t("deals.allGenres")),
        onChange: (value) => setFilters((prev) => ({ ...prev, genre: value })),
      },
      {
        id: "status",
        label: t("deals.status"),
        value: filters.status,
        neutral: "all",
        options: toOptions(facets.statuses, t("deals.allStatuses")),
        onChange: (value) => setFilters((prev) => ({ ...prev, status: value })),
      },
      {
        id: "kind",
        label: t("deals.type"),
        value: filters.kind,
        neutral: "all",
        options: toOptions(facets.kinds, t("deals.allTypes")),
        onChange: (value) => setFilters((prev) => ({ ...prev, kind: value })),
      },
    ],
    toggles: [
      scopeToggle("wishlist", filters.wishlistOnly, t("deals.wishlistOnly"), () =>
        setFilters((prev) => ({ ...prev, wishlistOnly: !prev.wishlistOnly })),
      ),
      scopeToggle("owned", filters.hideOwned, t("deals.hideOwned"), () =>
        setFilters((prev) => ({ ...prev, hideOwned: !prev.hideOwned })),
      ),
    ],
    onReset: () => setFilters(DEFAULT_PLAYTESTER_FILTERS),
  };
}

/**
 * itch.io toolbar.
 *
 * Price, category and platform are the three facets itch can express; the
 * backend spends at most two URL segments on them and filters the rest
 * client-side (see `features/itch/browse.ts`). The two toggles are shortcuts
 * over that same state: "playable in app" *is* the HTML5 platform facet, and
 * "my library" swaps the catalogue for the signed-in purchases.
 */
export function itchToolbar(
  filters: ItchFiltersState,
  setFilters: Setter<ItchFiltersState>,
  t: Translate,
): DealsTabToolbar {
  return {
    searchPlaceholder: t("itch.searchPlaceholder"),
    sort: {
      value: filters.sort,
      onChange: (value) =>
        setFilters((prev) => ({ ...prev, sort: value as ItchFiltersState["sort"] })),
      options: ITCH_SORTS.map((sort) => ({ value: sort.value, label: t(sort.label) })),
    },
    filters: [
      {
        id: "price",
        label: t("itch.price"),
        value: filters.price,
        neutral: "all",
        options: ITCH_PRICES.map((price) => ({
          value: price.value,
          label: t(price.label),
        })),
        onChange: (value) =>
          setFilters((prev) => ({ ...prev, price: value as ItchFiltersState["price"] })),
      },
      {
        id: "category",
        label: t("itch.category"),
        value: filters.category,
        neutral: "all",
        options: ITCH_CATEGORIES.map((category) => ({
          value: category.value,
          label: category.value === "all" ? t(category.label) : category.label,
        })),
        onChange: (value) => setFilters((prev) => ({ ...prev, category: value })),
      },
      {
        id: "platform",
        label: t("deals.platform"),
        value: filters.platform,
        neutral: "all",
        options: ITCH_PLATFORMS.map((platform) => ({
          value: platform.value,
          label: platform.label.startsWith("itch.") ? t(platform.label) : platform.label,
        })),
        onChange: (value) =>
          setFilters((prev) => ({
            ...prev,
            platform: value as ItchFiltersState["platform"],
          })),
      },
    ],
    toggles: [
      {
        id: "playable",
        label: t("itch.playableOnly"),
        icon: <Gamepad2 size={13} aria-hidden="true" />,
        active: filters.platform === "web",
        onToggle: () =>
          setFilters((prev) => ({
            ...prev,
            platform: prev.platform === "web" ? "all" : "web",
          })),
      },
      {
        id: "library",
        label: t("itch.myLibrary"),
        icon: <Library size={13} aria-hidden="true" />,
        active: filters.ownedOnly,
        onToggle: () =>
          setFilters((prev) => ({ ...prev, ownedOnly: !prev.ownedOnly })),
      },
    ],
    onReset: () => setFilters(DEFAULT_ITCH_FILTERS),
  };
}

function scopeToggle(
  id: string,
  active: boolean,
  label: string,
  onToggle: () => void,
): DealsToolbarToggle {
  return {
    id,
    label,
    icon: <Heart size={13} fill={active ? "currentColor" : "none"} aria-hidden="true" />,
    active,
    onToggle,
  };
}

/**
 * Web-games toolbar: one shape, filled from the portal's own facet table.
 * Sorts use i18n keys; common genres are localised through `webgames.genre.*`
 * and anything the table does not know keeps the portal's own label.
 */
export function webgamesToolbar(
  filters: WebGamesFiltersState,
  setFilters: Setter<WebGamesFiltersState>,
  source: WebGameSource,
  t: Translate,
): DealsTabToolbar {
  const facets = WEBGAMES_FACETS[source];

  const extraFilters: DealsToolbarFilter[] = [];
  if (facets.platform) {
    extraFilters.push({
      id: "platform",
      label: t("deals.platform"),
      value: filters.platform,
      neutral: "all",
      options: facets.platform.map((option) => ({
        value: option.value,
        label: t(option.label),
      })),
      onChange: (value) => setFilters((prev) => ({ ...prev, platform: value })),
    });
  }
  if (facets.interval) {
    extraFilters.push({
      id: "interval",
      label: t("webgames.interval"),
      value: filters.interval,
      neutral: defaultWebGamesFilters(source).interval,
      options: facets.interval.map((option) => ({
        value: option.value,
        label: t(option.label),
      })),
      onChange: (value) => setFilters((prev) => ({ ...prev, interval: value })),
    });
  }

  const toggles: DealsToolbarToggle[] = [];
  if (facets.multiplayer) {
    toggles.push({
      id: "multiplayer",
      label: t("webgames.multiplayer"),
      icon: <Users size={13} aria-hidden="true" />,
      active: filters.multiplayer,
      onToggle: () =>
        setFilters((prev) => ({ ...prev, multiplayer: !prev.multiplayer })),
    });
  }
  if (facets.phone) {
    toggles.push({
      id: "phone",
      label: t("webgames.phone"),
      icon: <Gamepad2 size={13} aria-hidden="true" />,
      active: filters.phone,
      onToggle: () => setFilters((prev) => ({ ...prev, phone: !prev.phone })),
    });
  }
  toggles.push(favouritesToggle(filters, setFilters, t));
  toggles.push(hideExternalToggle(filters, setFilters, t));

  return {
    searchPlaceholder: t("webgames.searchPlaceholder"),
    sort: {
      value: filters.sort,
      onChange: (value) => setFilters((prev) => ({ ...prev, sort: value })),
      options: facets.sorts.map((sort) => ({ value: sort.value, label: t(sort.label) })),
    },
    // Genres show as pills above the grid for every portal (Spawn's strip,
    // generalised); a select with the same value would be a redundant control.
    filters: extraFilters,
    toggles,
    onReset: () => setFilters(defaultWebGamesFilters(source)),
  };
}

/**
 * Toolbar for the merged "All portals" view.
 *
 * Only the search query is portable across portals, so this view deliberately
 * drops the per-portal facets. Ordering is client-side and the portal select
 * narrows the merged rows rather than the requests.
 */
export function allWebGamesToolbar(
  filters: WebGamesFiltersState,
  setFilters: Setter<WebGamesFiltersState>,
  t: Translate,
): DealsTabToolbar {
  return {
    searchPlaceholder: t("webgames.searchPlaceholder"),
    sort: {
      value: filters.sort,
      onChange: (value) => setFilters((prev) => ({ ...prev, sort: value })),
      options: WEBGAMES_ALL_SORTS.map((sort) => ({ value: sort.value, label: t(sort.label) })),
    },
    filters: [
      {
        id: "portal",
        label: t("webgames.portalFilter"),
        value: filters.category,
        neutral: "all",
        options: [
          { value: "all", label: t("webgames.source.all") },
          ...WEB_GAME_SOURCES.map((source) => ({
            value: source,
            label: t(`webgames.source.${source}`),
          })),
        ],
        onChange: (value) => setFilters((prev) => ({ ...prev, category: value })),
      },
    ],
    toggles: [
      favouritesToggle(filters, setFilters, t),
      hideExternalToggle(filters, setFilters, t),
    ],
    onReset: () => setFilters(defaultAllWebGamesFilters()),
  };
}

/**
 * "Hide external-only" toggle (drops `playMode === "external"` games
 * client-side).
 */
function hideExternalToggle(
  filters: WebGamesFiltersState,
  setFilters: Setter<WebGamesFiltersState>,
  t: Translate,
): DealsToolbarToggle {
  return {
    id: "hideExternalOnly",
    label: t("deals.hideExternalOnly"),
    icon: (
      <EyeOff
        size={13}
        aria-hidden="true"
      />
    ),
    active: filters.hideExternalOnly === true,
    onToggle: () =>
      setFilters((prev) => ({
        ...prev,
        hideExternalOnly: prev.hideExternalOnly !== true,
      })),
  };
}

function favouritesToggle(
  filters: WebGamesFiltersState,
  setFilters: Setter<WebGamesFiltersState>,
  t: Translate,
): DealsToolbarToggle {
  return {
    id: "favourites",
    label: t("ports.filter.favourites"),
    icon: <Heart size={13} fill={filters.favouritesOnly ? "currentColor" : "none"} aria-hidden="true" />,
    active: filters.favouritesOnly,
    onToggle: () =>
      setFilters((prev) => ({ ...prev, favouritesOnly: !prev.favouritesOnly })),
  };
}
