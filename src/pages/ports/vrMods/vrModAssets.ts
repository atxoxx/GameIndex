/**
 * Runtime loaders for the VR mods snapshot.
 *
 * Both JSON files live in `public/data` and are copied verbatim into
 * `out/renderer/data` by Vite. Fetching them keeps ~3.9 MB of JSON out of the
 * lazy tab chunk: the tab paints its skeleton immediately, then the parsed
 * catalogue arrives as plain data instead of compiled JavaScript.
 *
 * Promises are memoised for the session so remounting the tab or opening many
 * modals never downloads the files again. A rejection clears the memo, which
 * lets the tab's retry button (and a retried modal open) actually refetch.
 */
import type { VrModDetails, VrModsCatalog } from "../../../types/vrMod";
import { resolvePublicAssetUrl } from "../../../utils/publicAsset";

const CATALOG_LABEL = "VR mods catalog";
const DETAILS_LABEL = "VR mods details";

/** Relative to the page, so both the dev server and `file://` find it. */
const CATALOG_URL = resolvePublicAssetUrl("data/vr-mods.catalog.json");
const DETAILS_URL = resolvePublicAssetUrl("data/vr-mods.details.json");

async function fetchJson<T>(url: string | undefined, label: string): Promise<T> {
  if (!url) throw new Error(`${label}: asset URL is missing`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

let catalogPromise: Promise<VrModsCatalog> | null = null;
let detailsPromise: Promise<VrModDetails> | null = null;

/** Load (once) the catalogue body. */
export function loadVrModsCatalog(): Promise<VrModsCatalog> {
  if (!catalogPromise) {
    catalogPromise = fetchJson<VrModsCatalog>(CATALOG_URL, CATALOG_LABEL).catch((error: unknown) => {
      // A failed download must not poison every later attempt.
      catalogPromise = null;
      throw error;
    });
  }
  return catalogPromise;
}

/** Load (once) the heavy structured details shared by every modal. */
export function loadVrModDetails(): Promise<VrModDetails> {
  if (!detailsPromise) {
    detailsPromise = fetchJson<VrModDetails>(DETAILS_URL, DETAILS_LABEL).catch((error: unknown) => {
      detailsPromise = null;
      throw error;
    });
  }
  return detailsPromise;
}

/** Test hook: drop the memoised promises so a suite can exercise first loads
 * and retries without resetting every module. Not used by production code. */
export function resetVrModAssetCache(): void {
  catalogPromise = null;
  detailsPromise = null;
}
