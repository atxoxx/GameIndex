import { useRef, type KeyboardEvent } from "react";

export interface GameTabChipItem<T extends string = string> {
  id: T;
  label: string;
  count?: number | null;
  tone?: "default" | "warning" | "success";
}

export interface GameTabChipsProps<T extends string = string> {
  items: GameTabChipItem<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
}

/** Filter chips — a filter is a mode, not a navigation tab.
 *
 *  Roving tabindex: only the active chip is in the tab order; Arrow keys
 *  move focus between chips (activation stays with click/Enter/Space), and
 *  Home/End jump to the ends. */
export default function GameTabChips<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel,
  className,
}: GameTabChipsProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === value),
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    buttonRefs.current[next]?.focus();
  };

  return (
    <div
      className={["game-tab-chips", className ?? ""].filter(Boolean).join(" ")}
      role="group"
      aria-label={ariaLabel}
    >
      {items.map((item, index) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            className={[
              "game-tab-chip",
              active ? "is-active" : "",
              item.tone ? `game-tab-chip--${item.tone}` : "",
            ]
              .filter(Boolean)
              .join(" ")}
            aria-pressed={active}
            tabIndex={index === activeIndex ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            <span>{item.label}</span>
            {item.count !== undefined && item.count !== null && item.count > 0 && (
              <span className="game-tab-chip__count">{item.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
