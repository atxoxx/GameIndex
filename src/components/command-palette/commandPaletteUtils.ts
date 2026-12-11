import type {
  PaletteCategory,
  PaletteItem,
  PalettePin,
  PaletteRecentItem,
  MatchHighlight,
  CalculationResult,
  ParsedQueryFilters,
  LibraryStatsData,
} from "./commandPaletteTypes";
import { parsePlayTime, type Game } from "../../types/game";
import {
  foldSearchText,
  scoreFoldedSearchMatch,
  scoreSearchMatch,
  getSearchMatchRanges,
  levenshteinDistance,
} from "../../utils/search";

export { levenshteinDistance };

const RECENT_STORAGE_KEY = "gamelib.command_palette_recent:v2";
const MAX_RECENTS = 25;

export const THEME_COLORS: Record<string, { bg: string; text: string; accent: string }> = {
  adaptive: { bg: "#07070d", text: "#f5f6fc", accent: "#7c66ff" },
  dark: { bg: "#08090c", text: "#f3f5fa", accent: "#635bff" },
  materialyou: { bg: "#141218", text: "#e6e1e5", accent: "#d0bcff" },
  steam: { bg: "#10151d", text: "#ebeef2", accent: "#66c0f4" },
  epic: { bg: "#121212", text: "#f5f5f5", accent: "#0078f2" },
  modern: { bg: "#09090b", text: "#fafafa", accent: "#6366f1" },
  liquidglass: { bg: "#070913", text: "#ffffff", accent: "#00f0ff" },
  light: { bg: "#f8fafc", text: "#0f172a", accent: "#6d28d9" },
  nord: { bg: "#242933", text: "#eceff4", accent: "#88c0d0" },
  cyberpunk: { bg: "#050508", text: "#f8fafd", accent: "#00f0ff" },
  emerald: { bg: "#040a06", text: "#f0fdf4", accent: "#10b981" },
  dracula: { bg: "#181920", text: "#f8f8f2", accent: "#bd93f9" },
  solarized: { bg: "#001e26", text: "#fdf6e3", accent: "#268bd2" },
  tokyonight: { bg: "#13141c", text: "#c0caf5", accent: "#7aa2f7" },
  gruvbox: { bg: "#1d2021", text: "#fbf1c7", accent: "#fe8019" },
  catppuccin: { bg: "#181825", text: "#cdd6f4", accent: "#cba6f7" },
  sunset: { bg: "#140710", text: "#fff1f3", accent: "#ff6b6b" },
  oceanic: { bg: "#030d17", text: "#f0fdfa", accent: "#00e5ff" },
  rosepine: { bg: "#12101b", text: "#e0def4", accent: "#eb6f92" },
  synthwave: { bg: "#0f071a", text: "#fbf5ff", accent: "#ff2a85" },
  forest: { bg: "#060d08", text: "#f2fbf4", accent: "#84cc16" },
  desert: { bg: "#120c06", text: "#fffbeb", accent: "#e0ab55" },
  aurora: { bg: "#04030d", text: "#faf5ff", accent: "#9a6bff" },
  oled: { bg: "#000000", text: "#ffffff", accent: "#3b82f6" },
  highcontrast: { bg: "#000000", text: "#ffffff", accent: "#ffff00" },
};

/** Common gaming abbreviation aliases mapping for instant acronym searches */
const COMMON_ACRONYMS: Record<string, string[]> = {
  gow: ["god of war", "gears of war"],
  rdr: ["red dead redemption"],
  rdr2: ["red dead redemption 2", "red dead redemption ii"],
  cp2077: ["cyberpunk 2077", "cyberpunk"],
  bg3: ["baldur's gate 3", "baldurs gate 3", "baldur's gate iii"],
  bg1: ["baldur's gate", "baldurs gate"],
  bg2: ["baldur's gate ii", "baldur's gate 2"],
  gta: ["grand theft auto"],
  gta5: ["grand theft auto v", "grand theft auto 5"],
  gta4: ["grand theft auto iv", "grand theft auto 4"],
  re4: ["resident evil 4", "resident evil iv"],
  re2: ["resident evil 2", "resident evil ii"],
  re8: ["resident evil village", "resident evil 8"],
  hl2: ["half-life 2", "half life 2"],
  botw: ["breath of the wild", "the legend of zelda: breath of the wild"],
  totk: ["tears of the kingdom", "the legend of zelda: tears of the kingdom"],
  er: ["elden ring", "shadow of the erdtree"],
  sotet: ["shadow of the erdtree", "elden ring"],
  ds3: ["dark souls iii", "dark souls 3"],
  ds1: ["dark souls", "dark souls remastered"],
  ds2: ["dark souls ii", "dark souls 2"],
  hfw: ["horizon forbidden west"],
  hzd: ["horizon zero dawn"],
  tarkov: ["escape from tarkov"],
  mc: ["minecraft"],
  cod: ["call of duty"],
  mw2: ["modern warfare 2", "modern warfare ii"],
  civ6: ["civilization vi", "civilization 6"],
  mhw: ["monster hunter: world", "monster hunter world"],
  ac: ["assassin's creed", "animal crossing", "armored core"],
  ac6: ["armored core vi", "armored core 6"],
  ff7: ["final fantasy vii", "final fantasy 7"],
  ff14: ["final fantasy xiv", "final fantasy 14"],
  ffxiv: ["final fantasy xiv", "final fantasy 14"],
  ff16: ["final fantasy xvi", "final fantasy 16"],
  ffxvi: ["final fantasy xvi", "final fantasy 16"],
  dbd: ["dead by daylight"],
  poe: ["path of exile", "pillars of eternity"],
  lol: ["league of legends"],
  cs2: ["counter-strike 2", "counter strike 2"],
  csgo: ["counter-strike: global offensive"],
  tf2: ["team fortress 2"],
  wow: ["world of warcraft"],
  rottr: ["rise of the tomb raider"],
  sottr: ["shadow of the tomb raider"],
  tw3: ["the witcher 3", "witcher 3"],
  wukong: ["black myth: wukong", "black myth wukong", "wukong"],
  bmw: ["black myth: wukong", "black myth wukong"],
  hd2: ["helldivers 2", "helldivers ii"],
  helldivers: ["helldivers 2", "helldivers"],
  sf6: ["street fighter 6", "street fighter vi"],
  tekken8: ["tekken 8"],
  t8: ["tekken 8"],
  p3r: ["persona 3 reload"],
  p5r: ["persona 5 royal"],
  palworld: ["palworld"],
  val: ["valorant"],
  apex: ["apex legends"],
  d4: ["diablo iv", "diablo 4"],
  sm2: ["space marine 2", "warhammer 40,000: space marine 2"],
  stalker2: ["s.t.a.l.k.e.r. 2", "stalker 2"],
  kcd: ["kingdom come: deliverance", "kingdom come deliverance"],
  kcd2: ["kingdom come: deliverance ii", "kingdom come deliverance 2"],
  dd2: ["dragon's dogma 2", "dragons dogma 2"],
  tlou: ["the last of us", "the last of us part i"],
  tlou2: ["the last of us part ii", "the last of us part 2"],
  aw2: ["alan wake 2", "alan wake ii"],
};

const FOLDED_COMMON_ACRONYMS: Record<string, string[]> = Object.fromEntries(
  Object.entries(COMMON_ACRONYMS).map(([alias, phrases]) => [
    alias,
    phrases.map((phrase) => foldSearchText(phrase)).filter(Boolean),
  ])
);

/**
 * Parses structured power filters from the raw search string.
 * Supports:
 * - is:installed / is:cloud / is:running / is:wishlist / is:fav / is:unplayed / is:untracked / is:hidden
 * - source:steam / source:gog / source:epic / source:rockstar / source:ubisoft / source:local / source:emulator
 * - genre:rpg / tag:action
 * - dev:fromsoftware / pub:sony
 * - year:2024 / year:>2020 / year:<2015
 * - rating:>80 / rating:<60 / rating:4
 * - playtime:>10h / playtime:<5h / playtime:0
 * - size:>50gb / size:<10gb / size:>1tb
 * - sort:recent / sort:playtime / sort:rating / sort:name / sort:size
 */
export function parseQueryFilters(raw: string): ParsedQueryFilters {
  let text = raw.trim();
  const filters: ParsedQueryFilters = { cleanQuery: "" };

  // Remove leading scope trigger characters if any (@, >, /, #, $, ?, !, ~, =, %)
  // but preserve negation filters like !installed or !fav
  if (!/^!(?:installed|fav|unplayed|running)\b/i.test(text) && /^[@>/#$?!~=%]\s*/.test(text)) {
    text = text.replace(/^[@>/#$?!~=%]\s*/, "");
  }

  // Tokenize by whitespace while respecting quotes
  const tokens = text.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  const remainingTokens: string[] = [];

  for (const token of tokens) {
    const lower = token.toLowerCase();

    if (lower === "is:installed" || lower === "installed:true" || lower === "+installed") {
      filters.isInstalled = true;
    } else if (
      lower === "is:cloud" ||
      lower === "is:uninstalled" ||
      lower === "installed:false" ||
      lower === "!installed" ||
      lower === "-installed"
    ) {
      filters.isCloud = true;
    } else if (lower === "is:running" || lower === "running:true") {
      filters.isRunning = true;
    } else if (
      lower === "is:modded" ||
      lower === "is:mo2" ||
      lower === "mod:true" ||
      lower === "mo2:true" ||
      lower === "+mod" ||
      lower === "+mo2"
    ) {
      filters.isModded = true;
    } else if (lower === "is:vr" || lower === "vr:true") {
      filters.isVR = true;
    } else if (lower === "is:wishlist" || lower === "is:wishlisted" || lower === "wishlist:true") {
      filters.isWishlisted = true;
    } else if (
      lower === "is:fav" ||
      lower === "is:favorite" ||
      lower === "fav:true" ||
      lower === "favorite:true" ||
      lower === "+fav"
    ) {
      filters.isFavorite = true;
    } else if (lower === "!fav" || lower === "-fav" || lower === "fav:false") {
      filters.excludeFavorite = true;
    } else if (lower === "is:unplayed" || lower === "unplayed:true" || lower === "is:backlog") {
      filters.isUnplayed = true;
    } else if (lower === "is:untracked" || lower === "untracked:true") {
      filters.isUntracked = true;
    } else if (lower === "is:hidden" || lower === "hidden:true") {
      filters.isHidden = true;
    } else if (lower.startsWith("platform:")) {
      filters.platform = lower.split(":")[1]?.replace(/"/g, "");
    } else if (lower.startsWith("source:") || lower.startsWith("from:") || lower.startsWith("store:")) {
      filters.source = lower.split(":")[1]?.replace(/"/g, "");
    } else if (lower.startsWith("genre:") || lower.startsWith("g:")) {
      filters.genre = lower.split(":")[1]?.replace(/"/g, "");
    } else if (lower.startsWith("tag:") || lower.startsWith("t:")) {
      filters.tag = lower.split(":")[1]?.replace(/"/g, "");
    } else if (lower.startsWith("dev:") || lower.startsWith("developer:")) {
      filters.developer = lower.split(":")[1]?.replace(/"/g, "");
    } else if (lower.startsWith("pub:") || lower.startsWith("publisher:")) {
      filters.publisher = lower.split(":")[1]?.replace(/"/g, "");
    } else if (lower.startsWith("year:")) {
      const val = lower.slice(5).trim();
      if (val.startsWith(">")) {
        filters.yearOp = ">";
        filters.year = parseInt(val.slice(1), 10) || undefined;
      } else if (val.startsWith("<")) {
        filters.yearOp = "<";
        filters.year = parseInt(val.slice(1), 10) || undefined;
      } else {
        filters.yearOp = "=";
        filters.year = parseInt(val, 10) || undefined;
      }
    } else if (lower.startsWith("rating:") || lower.startsWith("score:")) {
      const val = lower.replace(/^(?:rating|score):/, "").trim();
      if (val.startsWith(">")) {
        filters.ratingOp = ">";
        filters.rating = parseFloat(val.slice(1)) || undefined;
      } else if (val.startsWith("<")) {
        filters.ratingOp = "<";
        filters.rating = parseFloat(val.slice(1)) || undefined;
      } else {
        filters.ratingOp = "=";
        filters.rating = parseFloat(val) || undefined;
      }
    } else if (lower.startsWith("playtime:") || lower.startsWith("time:") || lower.startsWith("hours:")) {
      const val = lower.replace(/^(?:playtime|time|hours):/, "").trim();
      if (val.startsWith(">")) {
        filters.playtimeOp = ">";
        filters.playtimeHours = parsePlaytimeStringToHours(val.slice(1));
      } else if (val.startsWith("<")) {
        filters.playtimeOp = "<";
        filters.playtimeHours = parsePlaytimeStringToHours(val.slice(1));
      } else {
        filters.playtimeOp = "=";
        filters.playtimeHours = parsePlaytimeStringToHours(val);
      }
    } else if (lower.startsWith("size:") || lower.startsWith("disk:")) {
      const val = lower.replace(/^(?:size|disk):/, "").trim();
      if (val.startsWith(">")) {
        filters.sizeOp = ">";
        filters.sizeBytes = parseSizeStringToBytes(val.slice(1));
      } else if (val.startsWith("<")) {
        filters.sizeOp = "<";
        filters.sizeBytes = parseSizeStringToBytes(val.slice(1));
      } else {
        filters.sizeOp = "=";
        filters.sizeBytes = parseSizeStringToBytes(val);
      }
    } else if (lower.startsWith("sort:")) {
      const val = lower.split(":")[1]?.replace(/"/g, "") as any;
      if (["recent", "playtime", "rating", "name", "size"].includes(val)) {
        filters.sort = val;
      }
    } else {
      remainingTokens.push(token);
    }
  }

  filters.cleanQuery = remainingTokens.join(" ").trim();
  return filters;
}

/**
 * Calculates a match score for a target text against a multi-token search query.
 * Returns -1 if not matching.
 *
 * Delegates the generic ranking to the shared engine and layers the gaming
 * acronym dictionary on top, so "cp2077" still reaches "Cyberpunk 2077".
 */
export function scoreMatch(
  query: string,
  target: string,
  extraTerms: (string | undefined)[] = []
): number {
  const base = scoreSearchMatch(query, target, extraTerms);
  const q = foldSearchText(query);
  if (!q) return base;

  const aliases = FOLDED_COMMON_ACRONYMS[q];
  if (aliases) {
    const foldedTarget = foldSearchText(target);
    for (const phrase of aliases) {
      if (phrase && foldedTarget.includes(phrase)) {
        return Math.max(base, 920);
      }
    }
  }
  return base;
}

export interface FoldedLibrarySearchFields {
  target: string;
  extraTerms: string[];
}

/** Score a library row without re-folding its immutable metadata each query. */
export function scoreFoldedMatch(queryFolded: string, fields: FoldedLibrarySearchFields): number {
  const base = scoreFoldedSearchMatch(queryFolded, fields.target, fields.extraTerms);
  if (!queryFolded) return base;

  const aliases = FOLDED_COMMON_ACRONYMS[queryFolded];
  if (aliases) {
    for (const phrase of aliases) {
      if (phrase && fields.target.includes(phrase)) return Math.max(base, 920);
    }
  }
  return base;
}

/**
 * Returns index ranges where the query matches within text for visual highlighting.
 */
export function getMatchRanges(text: string, query: string): MatchHighlight[] {
  return getSearchMatchRanges(text, query);
}

/**
 * Parses user size string (e.g. "50gb", "100mb", "1.5tb") into numeric bytes
 */
export function parseSizeStringToBytes(str: string): number | undefined {
  const match = str.trim().toLowerCase().match(/^([\d.,]+)\s*(b|kb|mb|gb|tb|kib|mib|gib|tib)?$/);
  if (!match) return undefined;
  const val = parseFloat(match[1].replace(/,/g, ""));
  if (isNaN(val)) return undefined;
  const unit = match[2] || "gb";

  if (unit === "b") return val;
  if (unit === "kb") return val * 1000;
  if (unit === "mb") return val * 1000 * 1000;
  if (unit === "gb") return val * 1000 * 1000 * 1000;
  if (unit === "tb") return val * 1000 * 1000 * 1000 * 1000;
  if (unit === "kib") return val * 1024;
  if (unit === "mib") return val * 1024 * 1024;
  if (unit === "gib") return val * 1024 * 1024 * 1024;
  if (unit === "tib") return val * 1024 * 1024 * 1024 * 1024;
  return val * 1000 * 1000 * 1000;
}

/**
 * Parses playtime string (e.g. "10h", "120m", "5.5 hours") into numeric hours
 */
export function parsePlaytimeStringToHours(str: string): number | undefined {
  const match = str.trim().toLowerCase().match(/^([\d.,]+)\s*(h|hr|hours?|m|min|minutes?)?$/);
  if (!match) return undefined;
  const val = parseFloat(match[1].replace(/,/g, ""));
  if (isNaN(val)) return undefined;
  const unit = match[2] || "h";

  if (unit.startsWith("m")) return val / 60;
  return val;
}

/**
 * Formats duration in seconds into human readable time (e.g. "1 hr 45 min", "42 sec", "15 min")
 */
export function formatDurationSeconds(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} sec`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) {
    const remSec = Math.round(sec % 60);
    return remSec > 0 ? `${mins} min ${remSec}s` : `${mins} min`;
  }
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  if (hours < 24) {
    return remMin > 0 ? `${hours} hr ${remMin} min` : `${hours} hr`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days} days`;
}

/**
 * Evaluates safe arithmetic expressions, unit conversions, download time estimations,
 * and aspect ratios (Raycast/Alfred style instant tool).
 */
export function evaluateExpression(query: string): CalculationResult | null {
  const q = query.trim();
  if (q.length < 2) return null;

  // 1. Download Time Estimator (e.g. "80 gb at 100 mbps", "50 gb @ 20 mb/s", "100 gb at 1 gbps", "40 gb in 50 mbps")
  const dlMatch = q.match(/^([\d.,]+)\s*(b|kb|mb|gb|tb|kib|mib|gib|tib)\s*(?:at|@|in)\s*([\d.,]+)\s*(mbps|gbps|kbps|mb\/s|gb\/s|kb\/s|mbit\/s|gbit\/s)$/i);
  if (dlMatch) {
    const sizeVal = parseFloat(dlMatch[1].replace(/,/g, ""));
    const sizeUnit = dlMatch[2].toLowerCase();
    const speedVal = parseFloat(dlMatch[3].replace(/,/g, ""));
    const speedUnit = dlMatch[4].toLowerCase();

    if (!isNaN(sizeVal) && !isNaN(speedVal) && speedVal > 0) {
      const sizeInBytes = parseSizeStringToBytes(`${sizeVal}${sizeUnit}`) || 0;
      let speedBytesPerSec = 0;

      if (speedUnit.includes("mbps") || speedUnit.includes("mbit/s")) {
        speedBytesPerSec = (speedVal * 1000 * 1000) / 8;
      } else if (speedUnit.includes("gbps") || speedUnit.includes("gbit/s")) {
        speedBytesPerSec = (speedVal * 1000 * 1000 * 1000) / 8;
      } else if (speedUnit.includes("kbps")) {
        speedBytesPerSec = (speedVal * 1000) / 8;
      } else if (speedUnit.includes("mb/s")) {
        speedBytesPerSec = speedVal * 1000 * 1000;
      } else if (speedUnit.includes("gb/s")) {
        speedBytesPerSec = speedVal * 1000 * 1000 * 1000;
      } else if (speedUnit.includes("kb/s")) {
        speedBytesPerSec = speedVal * 1000;
      }

      if (speedBytesPerSec > 0) {
        const totalSec = sizeInBytes / speedBytesPerSec;
        const formattedTime = formatDurationSeconds(totalSec);
        return {
          expression: `${sizeVal} ${sizeUnit.toUpperCase()} @ ${speedVal} ${speedUnit.toUpperCase()}`,
          result: `~${formattedTime}`,
          details: `Downloading ${sizeVal} ${sizeUnit.toUpperCase()} at ${speedVal} ${speedUnit.toUpperCase()} will take approximately ${formattedTime}`,
          unit: "Time",
          calcType: "download",
        };
      }
    }
  }

  // 2. Display Resolution / Aspect Ratio (e.g. "2560x1440 ratio", "3840 x 2160 aspect", "1920x1080 ratio", "2560*1440 aspect")
  const resMatch = q.match(/^(\d{3,5})\s*(?:x|\*)\s*(\d{3,5})\s*(?:ratio|aspect|res|resolution)?$/i);
  if (resMatch && (q.toLowerCase().includes("ratio") || q.toLowerCase().includes("aspect") || q.toLowerCase().includes("x") || q.toLowerCase().includes("res"))) {
    const w = parseInt(resMatch[1], 10);
    const h = parseInt(resMatch[2], 10);
    if (w > 0 && h > 0) {
      const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
      const divisor = gcd(w, h);
      let rw = w / divisor;
      let rh = h / divisor;

      // Normalize common display ratios (e.g. 8:5 -> 16:10, 64:27 -> 21:9)
      if (rw === 8 && rh === 5) {
        rw = 16;
        rh = 10;
      } else if (Math.abs(w / h - 21 / 9) < 0.05) {
        rw = 21;
        rh = 9;
      } else if (Math.abs(w / h - 32 / 9) < 0.05) {
        rw = 32;
        rh = 9;
      }

      const megapixels = ((w * h) / 1000000).toFixed(2);
      let standardName = "";
      if (w === 1920 && h === 1080) standardName = "FHD (1080p)";
      else if (w === 2560 && h === 1440) standardName = "QHD / 2K (1440p)";
      else if (w === 3840 && h === 2160) standardName = "4K UHD (2160p)";
      else if (w === 3440 && h === 1440) standardName = "UW-QHD Ultrawide";
      else if (w === 5120 && h === 1440) standardName = "Dual QHD (Super Ultrawide)";
      else if (w === 1280 && h === 720) standardName = "HD (720p)";
      else if (w === 1280 && h === 800) standardName = "Steam Deck (800p)";

      return {
        expression: `${w} × ${h} Resolution`,
        result: `${rw}:${rh} (${megapixels} MP)`,
        details: `${w} × ${h} has a ${rw}:${rh} aspect ratio with ${megapixels} million pixels${standardName ? ` · ${standardName}` : ""}`,
        unit: `${rw}:${rh}`,
        calcType: "resolution",
      };
    }
  }

  // 3. Data Unit Conversion (e.g. "45 gb in mb", "1.2 tb to gb", "1024 mb in gb", "500 gib to mib")
  const dataConvMatch = q.match(/^([\d.,]+)\s*(b|kb|mb|gb|tb|pb|kib|mib|gib|tib)\s*(?:in|to|=|as)\s*(b|kb|mb|gb|tb|pb|kib|mib|gib|tib)$/i);
  if (dataConvMatch) {
    const rawVal = parseFloat(dataConvMatch[1].replace(/,/g, ""));
    const fromUnit = dataConvMatch[2].toLowerCase();
    const toUnit = dataConvMatch[3].toLowerCase();

    if (!isNaN(rawVal)) {
      const toBytes = (v: number, u: string): number => {
        if (u === "b") return v;
        if (u === "kb") return v * 1000;
        if (u === "mb") return v * 1000 * 1000;
        if (u === "gb") return v * 1000 * 1000 * 1000;
        if (u === "tb") return v * 1000 * 1000 * 1000 * 1000;
        if (u === "pb") return v * 1000 * 1000 * 1000 * 1000 * 1000;
        if (u === "kib") return v * 1024;
        if (u === "mib") return v * 1024 * 1024;
        if (u === "gib") return v * 1024 * 1024 * 1024;
        if (u === "tib") return v * 1024 * 1024 * 1024 * 1024;
        return v;
      };

      const fromBytes = (bytes: number, u: string): number => {
        if (u === "b") return bytes;
        if (u === "kb") return bytes / 1000;
        if (u === "mb") return bytes / (1000 * 1000);
        if (u === "gb") return bytes / (1000 * 1000 * 1000);
        if (u === "tb") return bytes / (1000 * 1000 * 1000 * 1000);
        if (u === "pb") return bytes / (1000 * 1000 * 1000 * 1000 * 1000);
        if (u === "kib") return bytes / 1024;
        if (u === "mib") return bytes / (1024 * 1024);
        if (u === "gib") return bytes / (1024 * 1024 * 1024);
        if (u === "tib") return bytes / (1024 * 1024 * 1024 * 1024);
        return bytes;
      };

      const bytes = toBytes(rawVal, fromUnit);
      const converted = fromBytes(bytes, toUnit);
      const formatted = converted % 1 === 0 ? converted.toString() : converted.toFixed(2).replace(/\.?0+$/, "");

      return {
        expression: `${rawVal} ${fromUnit.toUpperCase()} → ${toUnit.toUpperCase()}`,
        result: `${formatted} ${toUnit.toUpperCase()}`,
        details: `${rawVal} ${fromUnit.toUpperCase()} = ${formatted} ${toUnit.toUpperCase()} (${formatBytes(bytes) || ""})`,
        unit: toUnit.toUpperCase(),
        calcType: "data",
      };
    }
  }

  // 4. Gaming Frame-Time / Refresh Rate Conversion (e.g. "144 fps to ms", "16.6 ms to fps", "240 fps in ms")
  const fpsMatch = q.match(/^([\d.,]+)\s*fps\s*(?:in|to|=|as)?\s*ms$/i);
  if (fpsMatch) {
    const fps = parseFloat(fpsMatch[1]);
    if (fps > 0) {
      const ms = (1000 / fps).toFixed(2);
      return {
        expression: `${fps} FPS frame time`,
        result: `${ms} ms`,
        details: `At ${fps} FPS, each frame takes ${ms} milliseconds`,
        unit: "ms",
        calcType: "frametime",
      };
    }
  }

  const msMatch = q.match(/^([\d.,]+)\s*ms\s*(?:in|to|=|as)?\s*fps$/i);
  if (msMatch) {
    const ms = parseFloat(msMatch[1]);
    if (ms > 0) {
      const fps = (1000 / ms).toFixed(1);
      return {
        expression: `${ms} ms frame time`,
        result: `${fps} FPS`,
        details: `A frame time of ${ms} ms corresponds to ~${fps} frames per second`,
        unit: "FPS",
        calcType: "frametime",
      };
    }
  }

  // 5. Pure Arithmetic & Percentages (e.g. "1440 * 2560", "120 / 60", "4.5 * 1024", "(100 + 25) * 1.2", "20% of 150")
  const percentOfMatch = q.match(/^([\d.,]+)\s*%\s*(?:of|\*)\s*([\d.,]+)$/i);
  if (percentOfMatch) {
    const pct = parseFloat(percentOfMatch[1].replace(/,/g, ""));
    const base = parseFloat(percentOfMatch[2].replace(/,/g, ""));
    if (!isNaN(pct) && !isNaN(base)) {
      const res = (pct / 100) * base;
      const formatted = res % 1 === 0 ? res.toString() : res.toFixed(4).replace(/\.?0+$/, "");
      return {
        expression: `${pct}% of ${base}`,
        result: formatted,
        details: `${pct}% of ${base} = ${formatted}`,
        calcType: "math",
      };
    }
  }

  if (!/^[\d\s.,+\-*/%^()xX]+$/.test(q)) return null;
  if (!/[\d]/.test(q) || !/[+\-*/%^xX]/.test(q)) return null;

  try {
    const normalized = q
      .replace(/x/gi, "*")
      .replace(/\^/g, "**")
      .replace(/(\d+(?:\.\d+)?)\s*%\s*(?:of|\*)\s*(\d+(?:\.\d+)?)/gi, "($1 / 100 * $2)")
      .replace(/,/g, "");

    // Strict validation to avoid dangerous code execution
    if (!/^[0-9+\-*/().\s*]+$/.test(normalized)) return null;

    const result = Function(`"use strict"; return (${normalized})`)();
    if (typeof result !== "number" || isNaN(result) || !isFinite(result)) return null;

    const formattedResult = Number.isInteger(result)
      ? result.toLocaleString()
      : result.toFixed(4).replace(/\.?0+$/, "");

    return {
      expression: q,
      result: formattedResult,
      details: `${q} = ${formattedResult}`,
      calcType: "math",
    };
  } catch {
    return null;
  }
}

/**
 * Calculates aggregate library statistics and KPIs
 */
export function calculateLibraryStats(games: Game[]): LibraryStatsData {
  const totalGames = games.length;
  const installedGames = games.filter((g) => g.installed).length;
  const totalSizeBytes = games.reduce((acc, g) => acc + (g.sizeBytes || 0), 0);
  const favoriteCount = games.filter((g) => g.favorite).length;

  let totalPlaytimeHours = 0;
  let unplayedCount = 0;
  let topPlayedGame: { name: string; playTime: string; coverArtUrl?: string } | undefined = undefined;
  let maxPlaytimeHours = 0;

  games.forEach((g) => {
    const hours = parsePlayTime(g.playTime || "") / 60;
    totalPlaytimeHours += hours;
    if (hours === 0 && !g.lastPlayed) {
      unplayedCount++;
    }
    if (hours > maxPlaytimeHours) {
      maxPlaytimeHours = hours;
      topPlayedGame = {
        name: g.name,
        playTime: g.playTime || `${Math.round(hours)}h`,
        coverArtUrl: g.coverArtUrl,
      };
    }
  });

  return {
    totalGames,
    installedGames,
    totalSizeBytes,
    totalPlaytimeHours: Math.round(totalPlaytimeHours * 10) / 10,
    favoriteCount,
    unplayedCount,
    topPlayedGame,
  };
}

/**
 * Formats a unix timestamp into relative text ("Just now", "5m ago", "2h ago", "Yesterday", "3d ago", or date)
 */
export function formatRelativeTime(
  timestamp: number | undefined,
  locale?: string
): string | null {
  if (!timestamp) return null;
  const now = Date.now();
  const diffSec = Math.floor((now - timestamp) / 1000);

  if (typeof Intl !== "undefined" && Intl.RelativeTimeFormat) {
    try {
      const rtf = new Intl.RelativeTimeFormat(locale || undefined, { numeric: "auto" });
      if (diffSec < 60) return rtf.format(-Math.max(1, diffSec), "second");
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return rtf.format(-diffMin, "minute");
      const diffHour = Math.floor(diffMin / 60);
      if (diffHour < 24) return rtf.format(-diffHour, "hour");
      const diffDays = Math.floor(diffHour / 24);
      if (diffDays < 14) return rtf.format(-diffDays, "day");
    } catch {
      // Fallback below
    }
  }

  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDays = Math.floor(diffHour / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 14) return `${diffDays}d ago`;

  return new Date(timestamp).toLocaleDateString(locale || undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Formats bytes to human-readable size
 */
export function formatBytes(bytes: number | undefined): string | null {
  if (bytes === undefined || bytes === null || isNaN(bytes) || bytes <= 0) return null;
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let val = bytes;
  let unitIndex = 0;
  while (val >= 1024 && unitIndex < units.length - 1) {
    val /= 1024;
    unitIndex++;
  }
  return `${val.toFixed(unitIndex >= 3 ? 1 : 0)} ${units[unitIndex]}`;
}

/**
 * Storage helpers for recent command executions and frecency management
 */
export function getRecentItems(): PaletteRecentItem[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveRecentItem(id: string, title: string, category: PaletteCategory) {
  try {
    const recents = getRecentItems();
    const existingIndex = recents.findIndex((r) => r.id === id);
    const existing = existingIndex !== -1 ? recents[existingIndex] : null;

    const updatedItem: PaletteRecentItem = {
      id,
      title,
      category,
      timestamp: Date.now(),
      frequency: (existing?.frequency || 0) + 1,
    };

    const next = recents.filter((r) => r.id !== id);
    next.unshift(updatedItem);

    localStorage.setItem(
      RECENT_STORAGE_KEY,
      JSON.stringify(next.slice(0, MAX_RECENTS))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function deleteRecentItem(id: string) {
  try {
    const recents = getRecentItems().filter((r) => r.id !== id);
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(recents));
  } catch {
    // Ignore
  }
}

export function clearRecentItems() {
  try {
    localStorage.removeItem(RECENT_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

// ── Pinned commands ────────────────────────────────────────────────────────
// Pins store only the stable id + category of an item. The palette re-resolves
// them against the live library/pages/actions on every open, so a renamed game
// or a removed route can never leave a stale entry behind.

const PIN_STORAGE_KEY = "gamelib.command_palette_pins:v1";
const MAX_PINS = 12;

export function getPinnedItems(): PalettePin[] {
  try {
    const raw = localStorage.getItem(PIN_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (pin): pin is PalettePin =>
        !!pin &&
        typeof pin.id === "string" &&
        typeof pin.title === "string" &&
        typeof pin.timestamp === "number"
    );
  } catch {
    return [];
  }
}

export function isPinnedItem(id: string): boolean {
  return getPinnedItems().some((pin) => pin.id === id);
}

/**
 * True when the secondary-actions drawer can produce a non-empty list for the
 * item. Quick actions alone are not enough: the drawer only knows how to build
 * game, store and calculator actions, and opening it for anything else would
 * leave an empty modal (and swallow Escape).
 */
export function itemHasDrawerActions(item: PaletteItem | null | undefined): boolean {
  if (!item) return false;
  return !!(item.gameData || item.storeData || item.calcData);
}

/**
 * Pin or unpin an item. Returns the new pinned state, or `false` when the
 * write failed (storage disabled / quota).
 */
export function togglePinnedItem(pin: Omit<PalettePin, "timestamp">): boolean {
  try {
    const pins = getPinnedItems();
    const existing = pins.find((entry) => entry.id === pin.id);
    if (existing) {
      localStorage.setItem(
        PIN_STORAGE_KEY,
        JSON.stringify(pins.filter((entry) => entry.id !== pin.id))
      );
      return false;
    }
    const next: PalettePin = { ...pin, timestamp: Date.now() };
    localStorage.setItem(
      PIN_STORAGE_KEY,
      JSON.stringify([next, ...pins].slice(0, MAX_PINS))
    );
    return true;
  } catch {
    return false;
  }
}

export function clearPinnedItems() {
  try {
    localStorage.removeItem(PIN_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

// ── Recent queries ─────────────────────────────────────────────────────────

const QUERY_STORAGE_KEY = "gamelib.command_palette_queries:v1";
const MAX_RECENT_QUERIES = 8;

export function getRecentQueries(): string[] {
  try {
    const raw = localStorage.getItem(QUERY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentQuery(query: string) {
  const trimmed = query.trim();
  if (trimmed.length < 2) return;
  try {
    const folded = trimmed.toLowerCase();
    const next = [
      trimmed,
      ...getRecentQueries().filter((entry) => entry.toLowerCase() !== folded),
    ];
    localStorage.setItem(QUERY_STORAGE_KEY, JSON.stringify(next.slice(0, MAX_RECENT_QUERIES)));
  } catch {
    // Ignore storage quota errors
  }
}

export function deleteRecentQuery(query: string) {
  try {
    const next = getRecentQueries().filter((entry) => entry !== query);
    localStorage.setItem(QUERY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
}

export function clearRecentQueries() {
  try {
    localStorage.removeItem(QUERY_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

/** Frecency half-life: a command's weight halves roughly every three days. */
const FRECENCY_HALF_LIFE_HOURS = 72;

/**
 * Frecency score combining how often a command was used with how recently.
 * A command used twice today outranks one used once last week, but a
 * frequently used older command can still surface above a one-off recent hit.
 */
export function frecencyScore(item: PaletteRecentItem, now: number = Date.now()): number {
  const frequency = Math.max(1, item.frequency || 1);
  const ageHours = Math.max(0, now - item.timestamp) / 3_600_000;
  const recency = Math.pow(0.5, ageHours / FRECENCY_HALF_LIFE_HOURS);
  return frequency * recency;
}

/** Sorts recent items by frecency (highest first) without mutating the input. */
export function sortRecentItems(
  items: PaletteRecentItem[],
  now: number = Date.now()
): PaletteRecentItem[] {
  return [...items].sort((a, b) => frecencyScore(b, now) - frecencyScore(a, now));
}

/**
 * Cleans and formats raw game synopses / descriptions into readable paragraphs:
 * - Decodes HTML entities commonly returned by store scrapers (&quot;, &amp;, etc.)
 * - Normalizes missing spaces after ellipses ("word...Next" -> "word... Next")
 * - Normalizes missing spaces after sentence punctuation ("word.Next" -> "word. Next")
 * - Splits into clean paragraphs on double newlines while collapsing excessive whitespace
 */
export function formatSummaryParagraphs(text?: string | null): string[] {
  if (!text) return [];
  const cleaned = text
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&ndash;/g, "–")
    .replace(/&mdash;/g, "—")
    .replace(/(\.{2,}|…)([A-Za-zÀ-ÿ0-9])/g, "$1 $2")
    .replace(/([a-zà-ÿ]{2,}[.!?])([A-ZÀ-ÖØ-ß])/g, "$1 $2")
    .replace(/[ \t]+/g, " ")
    .trim();

  const paragraphs = cleaned
    .split(/\r?\n\s*\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return paragraphs.length > 0 ? paragraphs : [cleaned];
}

