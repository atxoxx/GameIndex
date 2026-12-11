import { memo } from "react";
import { HelpCircle, Loader2, Search, X } from "lucide-react";
import type { PaletteCategory } from "./commandPaletteTypes";
import { PALETTE_SCOPES } from "./commandPaletteScopes";

interface CommandPaletteHeaderProps {
  inputId: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  rawQuery: string;
  onQueryChange: (val: string) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  scope: PaletteCategory;
  onClearScope: () => void;
  onClearQuery: () => void;
  isSearchingIgdb: boolean;
  onOpenCheatSheet: () => void;
  t: (key: string, vars?: Record<string, unknown>) => string;
  listId?: string;
  activeDescendantId?: string;
  itemCount?: number;
  compact?: boolean;
  suggestionContext?: {
    genres: string[];
    developers: string[];
    publishers: string[];
    platforms: string[];
  };
}

const IS_SUGGESTIONS = [
  "is:installed",
  "is:cloud",
  "is:fav",
  "is:unplayed",
  "is:running",
  "is:untracked",
  "is:hidden",
  "is:modded",
  "is:vr",
  "is:wishlist",
];

const SOURCE_SUGGESTIONS = ["steam", "gog", "epic", "rockstar", "ubisoft", "emulator", "local"];
const SORT_SUGGESTIONS = ["recent", "playtime", "rating", "name", "size"];

interface Suggestion {
  value: string;
  label: string;
}

function CommandPaletteHeaderBase({
  inputId,
  inputRef,
  rawQuery,
  onQueryChange,
  onKeyDown,
  scope,
  onClearScope,
  onClearQuery,
  isSearchingIgdb,
  onOpenCheatSheet,
  t,
  listId,
  activeDescendantId,
  itemCount,
  suggestionContext,
}: CommandPaletteHeaderProps) {
  const scopeDef = PALETTE_SCOPES.find((entry) => entry.id === scope);

  // Typing suggestions for power-filter tokens, derived during render from
  // the current in-progress token (text after the last space/tab).
  const tokenStart = Math.max(rawQuery.lastIndexOf(" "), rawQuery.lastIndexOf("\t"));
  const token = /\s$/.test(rawQuery) ? "" : rawQuery.slice(tokenStart + 1);
  const suggestions: Suggestion[] = [];

  if (token) {
    const pushFromList = (prefix: string, values: string[] | undefined, partial: string) => {
      for (const v of values ?? []) {
        if (v.toLowerCase().includes(partial)) {
          const text = /\s/.test(v) ? `${prefix}:"${v}"` : `${prefix}:${v}`;
          suggestions.push({ value: text, label: text });
          if (suggestions.length >= 6) return;
        }
      }
    };

    let m: RegExpMatchArray | null;
    if ((m = token.match(/^is:([a-z]*)$/i))) {
      const partial = m[1].toLowerCase();
      for (const opt of IS_SUGGESTIONS) {
        if (token.toLowerCase() === opt) continue;
        if (opt.slice(3).startsWith(partial)) {
          suggestions.push({ value: opt, label: opt });
          if (suggestions.length >= 6) break;
        }
      }
    } else if ((m = token.match(/^(?:genre|g):(.*)$/i))) {
      pushFromList("genre", suggestionContext?.genres, m[1].toLowerCase());
    } else if ((m = token.match(/^(?:dev|developer):(.*)$/i))) {
      pushFromList("dev", suggestionContext?.developers, m[1].toLowerCase());
    } else if ((m = token.match(/^(?:pub|publisher):(.*)$/i))) {
      pushFromList("pub", suggestionContext?.publishers, m[1].toLowerCase());
    } else if ((m = token.match(/^platform:(.*)$/i))) {
      pushFromList("platform", suggestionContext?.platforms, m[1].toLowerCase());
    } else if ((m = token.match(/^(?:source|from|store):(.*)$/i))) {
      const partial = m[1].toLowerCase();
      for (const v of SOURCE_SUGGESTIONS) {
        if (v.startsWith(partial)) {
          suggestions.push({ value: `source:${v}`, label: `source:${v}` });
          if (suggestions.length >= 6) break;
        }
      }
    } else if ((m = token.match(/^sort:(.*)$/i))) {
      const partial = m[1].toLowerCase();
      for (const v of SORT_SUGGESTIONS) {
        if (v.startsWith(partial)) {
          suggestions.push({ value: `sort:${v}`, label: `sort:${v}` });
          if (suggestions.length >= 6) break;
        }
      }
    }
  }

  const applySuggestion = (value: string) => {
    onQueryChange(rawQuery.slice(0, rawQuery.length - token.length) + value + " ");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Tab" && suggestions.length > 0) {
      e.preventDefault();
      applySuggestion(suggestions[0].value);
      return;
    }
    onKeyDown(e);
  };

  return (
    <div className="cp-header">
      <Search className="cp-header-icon" aria-hidden="true" />

      {scopeDef && scope !== "all" && (
        <button
          type="button"
          className="cp-header-scope"
          onClick={onClearScope}
          title={t("commandPalette.clearScope")}
        >
          <span>{t(scopeDef.labelKey)}</span>
          <X size={11} aria-hidden="true" />
        </button>
      )}

      <input
        id={inputId}
        ref={inputRef}
        type="text"
        className="cp-input"
        placeholder={t("commandPalette.placeholder")}
        value={rawQuery}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={handleKeyDown}
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={!!listId}
        aria-controls={listId}
        aria-activedescendant={activeDescendantId}
        aria-label={t("commandPalette.placeholder")}
      />

      <div className="cp-header-tools">
        {isSearchingIgdb && (
          <span className="cp-header-spinner" title={t("commandPalette.searchingIgdb")}>
            <Loader2 size={14} className="cp-spinner" aria-hidden="true" />
          </span>
        )}

        {itemCount !== undefined && rawQuery.length > 0 && (
          <span className="cp-header-count" title={t("commandPalette.itemCount", { count: itemCount })}>
            {itemCount}
          </span>
        )}

        {rawQuery.length > 0 && (
          <button
            type="button"
            className="cp-icon-btn"
            onClick={onClearQuery}
            title={`${t("commandPalette.clear")} (Esc)`}
            aria-label={t("commandPalette.clear")}
          >
            <X size={14} />
          </button>
        )}

        <button
          type="button"
          className="cp-icon-btn"
          onClick={onOpenCheatSheet}
          title={`${t("commandPalette.cheatSheet")} (Ctrl+H)`}
          aria-label={t("commandPalette.cheatSheet")}
        >
          <HelpCircle size={15} />
        </button>

        <kbd className="cp-kbd cp-header-esc" title={t("commandPalette.hintClose")}>
          Esc
        </kbd>
      </div>

      {suggestions.length > 0 && (
        <div className="cp-suggestions">
          {suggestions.map((s, i) => (
            <button
              key={`${i}:${s.value}`}
              type="button"
              className="cp-suggestion"
              onMouseDown={(e) => {
                e.preventDefault();
                applySuggestion(s.value);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default memo(CommandPaletteHeaderBase);
