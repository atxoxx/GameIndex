import type { GameMod } from "../../types/mods";
import { workshopItemId } from "./modNames";

/** Browse sources whose detail payload the inspector can render. */
export type ModDetailSource = "workshop" | "nexus";

export interface ModDetailTarget {
  source: ModDetailSource;
  /** Workshop ignores this; Nexus uses the game domain slug. */
  externalId: string;
  /** Published file id (Workshop) or numeric mod id (Nexus), as a string. */
  modId: string;
}

/** Numeric Nexus mod id, whether it came from the source link or MD5 match. */
export function nexusItemId(mod: GameMod): string | null {
  if (mod.nexusModId != null && mod.nexusModId > 0) return String(mod.nexusModId);
  if (mod.source === "nexus" && mod.sourceModId && /^\d+$/.test(mod.sourceModId)) {
    return mod.sourceModId;
  }
  return null;
}

/**
 * Detail payload target for an installed mod, or null when the mod is not
 * linkable to a remote page (unlinked local mods stay local-only).
 */
export function modDetailTarget(
  mod: GameMod,
  fallbackNexusDomain?: string,
): ModDetailTarget | null {
  if (mod.engine === "workshop") {
    const id = workshopItemId(mod);
    return id ? { source: "workshop", externalId: "", modId: id } : null;
  }

  const id = nexusItemId(mod);
  const domain = (mod.nexusDomain ?? fallbackNexusDomain)?.trim();
  if (!id || !domain) return null;
  return { source: "nexus", externalId: domain, modId: id };
}
