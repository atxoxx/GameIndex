import { useRef, type ComponentType, type KeyboardEvent } from "react";

export interface GameTabViewItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ComponentType<{ size?: number }>;
}

export interface GameTabViewSwitchProps<T extends string = string> {
  items: GameTabViewItem<T>[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
}

/** Compact segmented view switch used in the command row.
 *
 *  Roving tabindex: only the active segment is in the tab order; Arrow
 *  keys move focus between segments, Home/End jump to the ends. */
export default function GameTabViewSwitch<T extends string = string>({
  items,
  value,
  onChange,
  ariaLabel,
}: GameTabViewSwitchProps<T>) {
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
    <div className="game-tab-views" role="group" aria-label={ariaLabel}>
      {items.map((item, index) => {
        const Icon = item.icon;
        const active = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            type="button"
            className={`game-tab-views__btn${active ? " is-active" : ""}`}
            aria-pressed={active}
            tabIndex={index === activeIndex ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            title={item.label}
          >
            {Icon && <Icon size={14} />}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
