/**
 * Steam Workshop browsing through the Steam Web API.
 *
 * Workshop items are never downloaded by GameIndex — Steam owns the
 * subscription — but the catalogue and detail pages can be browsed with the
 * connected Steam Web API key. Detail falls back to the keyless legacy
 * endpoint.
 */
import { formBody, httpJson, httpText } from "../../lib/http";
import { loadSteamSession } from "../stores/steamSession";
import type {
  RemoteModDependency,
  RemoteModDetail,
  RemoteModFile,
  RemoteModSearch,
  RemoteModSummary,
} from "./types";

const QUERY_URL = "https://api.steampowered.com/IPublishedFileService/QueryFiles/v1/";
const DETAILS_URL = "https://api.steampowered.com/IPublishedFileService/GetDetails/v1/";
const LEGACY_DETAILS_URL =
  "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/";

function key(): string | null {
  return loadSteamSession()?.apiKey?.trim() || null;
}

function workshopUrl(id: string): string {
  return `https://steamcommunity.com/sharedfiles/filedetails/?id=${encodeURIComponent(id)}`;
}

function str(value: unknown, ...keys: string[]): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const entry = record[key];
    if (typeof entry === "string" && entry.trim()) return entry.trim();
    if (typeof entry === "number" && Number.isFinite(entry)) return String(entry);
  }
  return undefined;
}

function num(value: unknown, ...keys: string[]): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const entry = record[key];
    if (typeof entry === "number" && Number.isFinite(entry)) return entry;
    if (typeof entry === "string" && entry.trim()) {
      const parsed = Number(entry);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function list(value: unknown, ...keys: string[]): unknown[] {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const entry = record[key];
    if (Array.isArray(entry)) return entry;
  }
  return [];
}

function summaryFrom(record: unknown): RemoteModSummary | null {
  const id = str(record, "publishedfileid", "published_file_id");
  if (!id) return null;
  return {
    source: "workshop",
    id,
    name: str(record, "title") ?? id,
    author: str(record, "creator"),
    summary: str(record, "short_description", "file_description", "description"),
    version: str(record, "time_updated"),
    downloads: num(record, "subscriptions", "views"),
    endorsements: num(record, "favorited", "favorites"),
    updatedAt: str(record, "time_updated"),
    createdAt: str(record, "time_created"),
    thumbnailUrl: str(record, "preview_url"),
    url: workshopUrl(id),
    fileCount: 1,
  };
}

function responseDetails(payload: unknown): unknown[] {
  if (!payload || typeof payload !== "object") return [];
  const response = (payload as Record<string, unknown>).response;
  return list(response, "publishedfiledetails");
}

export function workshopKeyAvailable(): boolean {
  return !!key();
}

export async function browseWorkshop(
  appId: string,
  query: string,
  sort: string,
  page: number,
  pageSize: number,
): Promise<RemoteModSearch> {
  const apiKey = key();
  if (!apiKey) throw new Error("Connect your Steam account to browse the Workshop");
  const url = new URL(QUERY_URL);
  url.searchParams.set("key", apiKey);
  url.searchParams.set("appid", appId);
  url.searchParams.set("search_text", query);
  url.searchParams.set("query_type", sort === "latest" ? "0" : "9");
  url.searchParams.set("numperpage", String(pageSize));
  url.searchParams.set("page", String(page));
  url.searchParams.set("return_details", "true");
  url.searchParams.set("filetype", "0");
  url.searchParams.set("days", "-1");
  const payload = await httpJson<unknown>(url.toString(), { timeoutMs: 25_000 });
  const details = responseDetails(payload);
  const response =
    payload && typeof payload === "object"
      ? ((payload as Record<string, unknown>).response as Record<string, unknown> | undefined)
      : undefined;
  const total = num(response, "total");
  const results = details
    .map(summaryFrom)
    .filter((entry): entry is RemoteModSummary => !!entry);
  return {
    source: "workshop",
    query,
    results,
    page,
    total,
    hasMore: total !== undefined ? page * pageSize < total : results.length >= pageSize,
  };
}

async function fetchDetailPayload(modId: string): Promise<unknown> {
  const apiKey = key();
  if (apiKey) {
    try {
      const response = await httpText(DETAILS_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: formBody({
          key: apiKey,
          "publishedfileids[0]": modId,
          includeadditionalpreviews: "true",
          includeimages: "true",
          includevideos: "true",
          includetags: "true",
          includechildren: "true",
          includekvtags: "true",
          strip_description_bbcode: "false",
        }),
        timeoutMs: 25_000,
      });
      if (response.ok) return JSON.parse(response.text) as unknown;
    } catch {
      /* fall back to the keyless endpoint */
    }
  }
  const response = await httpText(LEGACY_DETAILS_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: formBody({
      itemcount: "1",
      "publishedfileids[0]": modId,
    }),
    timeoutMs: 25_000,
  });
  return JSON.parse(response.text) as unknown;
}

/**
 * Human titles for installed Workshop items, keyed by published file id.
 *
 * The scanner can only read a local manifest, so most items fall back to
 * `Workshop #<id>`. The keyless legacy endpoint answers for public items and
 * is cached for the session, so reopening the export modal costs nothing.
 */
const workshopTitleCache = new Map<string, string>();
export const WORKSHOP_TITLE_BATCH_LIMIT = 200;
const TITLE_CHUNK_SIZE = 100;

async function fetchWorkshopTitleChunk(ids: string[]): Promise<void> {
  const body: Record<string, string> = { itemcount: String(ids.length) };
  ids.forEach((id, index) => {
    body[`publishedfileids[${index}]`] = id;
  });
  try {
    const response = await httpText(LEGACY_DETAILS_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: formBody(body),
      timeoutMs: 8_000,
    });
    if (!response.ok) return;
    for (const record of responseDetails(JSON.parse(response.text) as unknown)) {
      const id = str(record, "publishedfileid");
      const title = str(record, "title");
      const result = num(record, "result");
      if (!id || !title) continue;
      if (result !== undefined && result !== 1) continue;
      workshopTitleCache.set(id, title);
    }
  } catch {
    /* offline or rate-limited: the loader keeps the fallback ids */
  }
}

export async function workshopTitles(ids: string[]): Promise<Record<string, string>> {
  const unique = [
    ...new Set(ids.map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id))),
  ].slice(0, WORKSHOP_TITLE_BATCH_LIMIT);
  const missing = unique.filter((id) => !workshopTitleCache.has(id));

  if (missing.length > 0) {
    const chunks: string[][] = [];
    for (let index = 0; index < missing.length; index += TITLE_CHUNK_SIZE) {
      chunks.push(missing.slice(index, index + TITLE_CHUNK_SIZE));
    }
    await Promise.all(chunks.map(fetchWorkshopTitleChunk));
  }

  const titles: Record<string, string> = {};
  for (const id of unique) {
    const title = workshopTitleCache.get(id);
    if (title) titles[id] = title;
  }
  return titles;
}

/** How long a workshop detail payload stays warm for the detail pane. */
const WORKSHOP_DETAIL_TTL_MS = 5 * 60_000;
const workshopDetailCache = new Map<string, { at: number; value: RemoteModDetail }>();
const workshopDetailInflight = new Map<string, Promise<RemoteModDetail>>();

export async function detailWorkshop(_appId: string, modId: string): Promise<RemoteModDetail> {
  const cached = workshopDetailCache.get(modId);
  if (cached && Date.now() - cached.at < WORKSHOP_DETAIL_TTL_MS) {
    return cached.value;
  }
  const pending = workshopDetailInflight.get(modId);
  if (pending) return pending;

  const task = loadWorkshopDetail(modId)
    .then((value) => {
      workshopDetailCache.set(modId, { at: Date.now(), value });
      return value;
    })
    .finally(() => {
      workshopDetailInflight.delete(modId);
    });
  workshopDetailInflight.set(modId, task);
  return task;
}

/**
 * Build the detail payload from a GetDetails/GetPublishedFileDetails record.
 * Kept pure so the tag/children parsing can be tested without the network.
 */
export function workshopDetailFrom(
  record: unknown,
  childTitles: Record<string, string> = {},
): RemoteModDetail {
  const summaryEntry = summaryFrom(record);
  if (!summaryEntry) throw new Error("Workshop item not found");

  const gallery: string[] = [];
  const push = (url: string | undefined) => {
    if (url && !gallery.includes(url)) gallery.push(url);
  };
  push(str(record, "preview_url"));
  for (const key of ["images", "additional_previews"]) {
    for (const image of list(record, key)) push(str(image, "url", "preview_url"));
  }
  for (const video of list(record, "videos")) push(str(video, "url"));

  const tags: string[] = [];
  for (const entry of list(record, "tags")) {
    const tag =
      typeof entry === "string" || typeof entry === "number"
        ? String(entry).trim()
        : str(entry, "tag", "name");
    if (tag && !tags.includes(tag)) tags.push(tag);
  }

  const dependencies: RemoteModDependency[] = [];
  for (const id of workshopChildIds(record)) {
    dependencies.push({ id, title: childTitles[id], url: workshopUrl(id) });
  }

  const fileName = str(record, "filename") ?? summaryEntry.name;
  const files: RemoteModFile[] = [
    {
      id: summaryEntry.id,
      name: fileName,
      version: summaryEntry.version,
      sizeBytes: num(record, "file_size"),
      uploadedAt: str(record, "time_updated"),
      category: "Workshop",
      isPrimary: true,
      downloadKind: "steam",
      downloadUrl: workshopUrl(summaryEntry.id),
      fileName,
    },
  ];
  return {
    summary: summaryEntry,
    description:
      str(record, "description", "file_description", "short_description") ??
      summaryEntry.summary,
    gallery,
    files,
    links: [{ label: "Steam Workshop", url: workshopUrl(summaryEntry.id) }],
    ...(tags.length > 0 ? { tags } : {}),
    ...(dependencies.length > 0 ? { dependencies } : {}),
  };
}

/** Published-file ids of the author-declared required items. */
function workshopChildIds(record: unknown): string[] {
  const ids: string[] = [];
  for (const child of list(record, "children")) {
    const id =
      typeof child === "string" || typeof child === "number"
        ? String(child).trim()
        : str(child, "publishedfileid", "published_file_id", "id");
    if (id && /^\d+$/.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function loadWorkshopDetail(modId: string): Promise<RemoteModDetail> {
  const details = responseDetails(await fetchDetailPayload(modId));
  const record = details[0];
  const result = num(record, "result");
  if (result !== undefined && result !== 1) {
    throw new Error("Workshop item not found or no longer public");
  }
  const childIds = workshopChildIds(record);
  // The legacy endpoint returns dependency ids without titles; the cached
  // keyless title lookup fills them in so the detail pane can name them.
  const childTitles = childIds.length > 0 ? await workshopTitles(childIds) : {};
  return workshopDetailFrom(record, childTitles);
}
