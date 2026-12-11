import { useCallback, useEffect, useMemo, useState } from "react";
import { useMo2, type UseMo2Options } from "../../hooks/useMo2";
import type { Game } from "../../types/game";

/**
 * Keep MO2 filesystem discovery idle until a surface actually needs it.
 *
 * `useMo2(null)` deliberately clears its state without invoking the backend.
 * The first demand switches it to the real game, whether that demand is a
 * configured MO2 launch, the MO2 workspace tab, or the reader's first pointer
 * or keyboard interaction with the installed-mod manager.
 */
export function useDemandMo2(
  game: Game,
  needed: boolean,
  options: UseMo2Options = {},
) {
  const [demanded, setDemanded] = useState(needed);
  const active = demanded || needed;

  useEffect(() => {
    if (needed) setDemanded(true);
  }, [needed]);

  const controller = useMo2(active ? game : null, options);
  const request = useCallback(() => setDemanded(true), []);

  return useMemo(
    () => ({ ...controller, requested: active, request }),
    [controller, active, request]
  );
}
