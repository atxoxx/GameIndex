/** True while either the global command palette or a Store palette is open. */
export function isSearchPaletteActive(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector('.cp-backdrop, .store-search-palette-scrim, [role="dialog"][aria-modal="true"]') !==
      null
  );
}

/**
 * Store-local fallback for embeddings without TopNav. In the real shell TopNav
 * owns Ctrl/Cmd+K in capture phase, so `defaultPrevented` keeps these handlers
 * from opening a second palette or stealing focus.
 */
export function handleStorePaletteShortcut(
  event: KeyboardEvent,
  onShortcut: () => void
): boolean {
  if (event.defaultPrevented || isSearchPaletteActive()) return false;
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return false;
  event.preventDefault();
  onShortcut();
  return true;
}
