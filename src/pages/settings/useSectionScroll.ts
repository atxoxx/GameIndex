import { useEffect } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

const FLASH_CLASS = "settings-flash";
const FLASH_MS = 1700;

function prefersReducedMotion() {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * useSectionScroll — URL-driven deep-linking inside a settings tab.
 *
 * Reads the `?section=` query param and, whenever it names one of the
 * section ids in `sectionIds`, scrolls that section into view and briefly
 * flashes an accent ring around it. `?highlight=<id>` additionally flashes
 * the exact row a search result pointed at — and scrolls that row into
 * view too (centered), the same way the section path scrolls, so a jump to
 * "download folder" actually lands on the control rather than the top of
 * its card.
 *
 * One navigation path: search results and direct deep-links all go through
 * the URL, so back/refresh/forward all behave. The location key is a
 * dependency as well, so searching for the same destination twice replays
 * the scroll/flash instead of silently doing nothing.
 *
 * Under `prefers-reduced-motion` the flash is skipped entirely (it is a
 * motion effect) and every scroll is instant.
 */
export function useSectionScroll(sectionIds: readonly string[]) {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const target = searchParams.get("section");
  const highlight = searchParams.get("highlight");

  useEffect(() => {
    if (!target || !sectionIds.includes(target)) return;

    const reduced = prefersReducedMotion();
    const startedAt = performance.now();
    let frame = 0;
    let cancelled = false;
    let clearFlash: number | undefined;

    const flash = (el: HTMLElement) => {
      if (reduced) return;
      el.classList.remove(FLASH_CLASS);
      void el.offsetWidth;
      el.classList.add(FLASH_CLASS);
      clearFlash = window.setTimeout(
        () => el.classList.remove(FLASH_CLASS),
        FLASH_MS,
      );
    };

    // Tabs are lazy chunks, so on a deep-link the section (or the highlighted
    // row inside it) can appear a few frames after the page mounts. Poll for
    // both briefly: the row wins when it exists (search jumps named it), the
    // section is the fallback once the row's wait window expires so a dead
    // highlight id never strands the jump.
    let sectionScrolled = false;
    const tryScroll = () => {
      if (cancelled) return;
      const row = highlight ? document.getElementById(highlight) : null;
      if (row) {
        flash(row);
        row.scrollIntoView({
          behavior: reduced ? "auto" : "smooth",
          block: "center",
        });
        return;
      }
      const waited = performance.now() - startedAt;
      if (!sectionScrolled) {
        const section = document.getElementById(target);
        if (section && (!highlight || waited > 600)) {
          sectionScrolled = true;
          flash(section);
          section.scrollIntoView({
            behavior: reduced ? "auto" : "smooth",
            block: "start",
          });
        }
      }
      // Keep polling until the row shows up (or the wait window expires) so a
      // late-mounting highlighted row still gets scrolled into view.
      if (waited < 2500 && (highlight || !sectionScrolled)) {
        frame = requestAnimationFrame(tryScroll);
      }
    };

    frame = requestAnimationFrame(tryScroll);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (clearFlash) window.clearTimeout(clearFlash);
    };
    // Re-run whenever the target section/highlight or the navigation changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, highlight, location.key]);

  return target;
}
