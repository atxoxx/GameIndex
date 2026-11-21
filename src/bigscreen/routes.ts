// Route-level desktop/bigscreen switch.
//
// Kept free of section/path concerns (those live in `sections.ts`) and of
// the route table itself (`src/routes/routePairs.ts`), so desktop routing
// can import just this component without pulling in the section model.

import type { ReactNode } from "react";
import { useBigScreen } from "../context/BigScreenContext";

export interface ShellSwitchProps {
  /** Always-rendered desktop page (also the bigscreen fallback). */
  desktop: ReactNode;
  /** Optional controller-first variant shown when Big Screen is on. */
  bigscreen?: ReactNode;
}

/**
 * Renders the bigscreen variant when Big Screen Mode is active, otherwise
 * the desktop page. Routes without a `bigscreen` variant fall through to
 * the desktop page.
 */
export function ShellSwitch({ desktop, bigscreen }: ShellSwitchProps): ReactNode {
  const { isBigScreen } = useBigScreen();
  return isBigScreen ? bigscreen ?? desktop : desktop;
}
