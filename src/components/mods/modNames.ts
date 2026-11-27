import type { GameMod } from "../../types/mods";

/**
 * Published file id of an installed Steam Workshop item. The scanner writes it
 * into `notes`; older rows only carry it as the folder name.
 */
export function workshopItemId(mod: GameMod): string | null {
  if (mod.engine !== "workshop") return null;
  const fromNotes = mod.notes?.match(/workshop:(\d+)/);
  if (fromNotes) return fromNotes[1];
  const fromPath = mod.path.match(/(\d+)(?:\.disabled)?[\\/]?$/);
  return fromPath ? fromPath[1] : null;
}

/** True while the scanner had no local manifest to read a title from. */
export function isWorkshopPlaceholder(name: string): boolean {
  return /^workshop #\d+$/i.test(name.trim());
}

/**
 * Display name for the app UI. Rows whose title Steam has not answered for yet
 * keep the scanner's `Workshop #<id>` placeholder.
 */
export function modDisplayName(mod: GameMod, titles: Record<string, string>): string {
  const id = workshopItemId(mod);
  if (!id || !isWorkshopPlaceholder(mod.name)) return mod.name;
  return titles[id]?.trim() || mod.name;
}

/**
 * Export label: keeps the id next to the resolved title so a shared list can
 * still be matched back to the Workshop item.
 */
export function exportModName(mod: GameMod, titles: Record<string, string>): string {
  const id = workshopItemId(mod);
  if (!id || !isWorkshopPlaceholder(mod.name)) return mod.name;
  const title = titles[id]?.trim();
  return title ? `${title} (Workshop #${id})` : `Workshop #${id}`;
}
