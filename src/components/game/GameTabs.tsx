import { useEffect, useRef, type ComponentType, type ReactNode } from "react";
import { SubTabs } from "../ui/SubTabs";

export interface GameTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ComponentType<{ size?: number; className?: string }>;
  count?: number | null;
  /** Optional status indicator rendered after the label. */
  badge?: ReactNode;
}

export interface GameTabsProps<T extends string = string> {
  tabs: GameTabItem<T>[];
  activeTab: T;
  onChange: (tabId: T) => void;
  /** Optional: warm a tab's lazy chunk on hover/focus (see `SubTabs`). */
  onTabIntent?: (tabId: T) => void;
  className?: string;
  ariaLabel?: string;
}

/**
 * GameTabs — thin adapter over the shared `SubTabs` primitive.
 *
 * All detail pages now ride the same undelimited strip (labels in the page
 * flow, one sliding accent underline), so this keeps the historic
 * `tabs`/`activeTab` prop names without a second implementation of the
 * scroll-centering and keyboard logic.
 *
 * `SubTabs` renders plain tab buttons; this adapter stamps each with
 * `id="game-tab-<id>"` + `aria-controls="game-panel-<id>"` so the kept-
 * mounted panels can point back with `aria-labelledby`. The wrapper is
 * `display: contents` so the sticky strip's containing block stays the
 * page (same reason as `.ui-item-gameTabs` in game-page.css).
 */
export default function GameTabs<T extends string = string>({
  tabs,
  activeTab,
  onChange,
  onTabIntent,
  className,
  ariaLabel = "Game navigation tabs",
}: GameTabsProps<T>) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const buttons =
      rootRef.current?.querySelectorAll<HTMLElement>('[role="tab"]');
    buttons?.forEach((button, index) => {
      const item = tabs[index];
      if (!item) return;
      button.id = `game-tab-${item.id}`;
      button.setAttribute("aria-controls", `game-panel-${item.id}`);
    });
  }, [tabs]);

  return (
    <div ref={rootRef} style={{ display: "contents" }}>
      <SubTabs
        items={tabs}
        value={activeTab}
        onChange={onChange}
        onTabIntent={onTabIntent}
        ariaLabel={ariaLabel}
        sticky
        className={["game-tabs", className ?? ""].filter(Boolean).join(" ")}
      />
    </div>
  );
}
