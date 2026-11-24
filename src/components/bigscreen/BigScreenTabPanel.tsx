// BigScreenTabPanel — per-tab scroll container.
//
// Inactive-vs-active architecture
// ────────────────────────────────
// A panel mounts its children on its first activation and then keeps them
// alive. Before that point the children are not in the React tree, so their
// effects, requests, media players and webviews cannot start for a tab the
// user has never opened. Once mounted, the absolutely-positioned inactive
// state preserves the panel's scroll and focus state across tab switches.
//
// Accessibility
// ─────────────
// `role="tabpanel"` ties the panel to the corresponding tab in the
// `BigScreenTabBar`. Inactive panels are hidden from assistive technology and
// made inert, while remaining laid out for state preservation.

import { useEffect, useState, type ReactNode } from "react";

export interface BigScreenTabPanelProps {
  /** Unique tab id matching the `TabDef<T>.id` used in the TabBar. */
  tabId: string;
  /** The currently active tab id. Compared against `tabId`. */
  activeTab: string;
  /** Mounted on first activation, then kept alive for scroll/focus state. */
  children: ReactNode;
  /** Optional className passthrough for context-specific tweaks. */
  className?: string;
}

export default function BigScreenTabPanel({
  tabId,
  activeTab,
  children,
  className,
}: BigScreenTabPanelProps) {
  const isActive = activeTab === tabId;
  const [hasActivated, setHasActivated] = useState(isActive);

  useEffect(() => {
    if (isActive) setHasActivated(true);
  }, [isActive]);

  return (
    <div
      role="tabpanel"
      id={`bigscreen-tabpanel-${tabId}`}
      aria-labelledby={`bigscreen-tab-${tabId}`}
      aria-hidden={!isActive}
      inert={!isActive}
      data-tab-id={tabId}
      data-active={isActive ? "true" : "false"}
      className={[
        "bigscreen-tab-panel",
        isActive ? "active" : "",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {hasActivated ? children : null}
    </div>
  );
}
