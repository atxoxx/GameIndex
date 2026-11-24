import { memo, useCallback, useEffect, useRef } from "react";
import {
  clampSidebarWidthForViewport,
  useSidebarCollapse,
} from "../../context/SidebarCollapseContext";
import { useLanguage } from "../../context/LanguageContext";

/**
 * SidebarResizeHandle
 * ───────────────────
 * Interactive grab handle positioned on the right border of the sidebar.
 * Features:
 *   • Real-time drag resizing with document mouse event listeners.
 *   • Visual drag indicator with active glow.
 *   • Double-click to reset width to standard default (280px).
 *   • Touch & mouse friendly with accessible tooltip.
 */
function SidebarResizeHandleBase() {
  const {
    isIconRail,
    sidebarWidth,
    setSidebarWidth,
    resetSidebarWidth,
    isResizing,
    setIsResizing,
  } = useSidebarCollapse();
  const { t } = useLanguage();
  const startXRef = useRef(0);
  const startWidthRef = useRef(0);
  const latestXRef = useRef(0);

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (isIconRail || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const sidebarEl = (e.currentTarget as HTMLElement).closest(".sidebar") as HTMLElement | null;
      const currentWidth = sidebarEl?.getBoundingClientRect().width || sidebarWidth;

      startXRef.current = e.clientX;
      latestXRef.current = e.clientX;
      startWidthRef.current = currentWidth;
      setIsResizing(true);
    },
    [isIconRail, sidebarWidth, setIsResizing]
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      resetSidebarWidth();
    },
    [resetSidebarWidth]
  );

  useEffect(() => {
    if (!isResizing) return;

    let frame = 0;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;

    const applyWidth = (clientX: number) => {
      const width = clampSidebarWidthForViewport(
        startWidthRef.current + clientX - startXRef.current,
        window.innerWidth,
      );
      // Drag frames update layout directly. Context state (and therefore the
      // rest of the app shell) changes only once, on mouse release.
      document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
      return width;
    };

    function handleMouseMove(e: MouseEvent) {
      latestXRef.current = e.clientX;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        applyWidth(latestXRef.current);
      });
    }

    function handleMouseUp() {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      const finalWidth = applyWidth(latestXRef.current);
      if (finalWidth !== startWidthRef.current) setSidebarWidth(finalWidth);
      setIsResizing(false);
    }

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
  }, [isResizing, setSidebarWidth, setIsResizing]);

  if (isIconRail) return null;

  return (
    <div
      className={`sidebar-resize-handle${isResizing ? " is-resizing" : ""}`}
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      title={t("sidebar.resizeHandleTooltip")}
      role="separator"
      aria-orientation="vertical"
      aria-label={t("sidebar.resizeHandleAria")}
      tabIndex={0}
      onKeyDown={(e) => {
        const currentWidth =
          (e.currentTarget as HTMLElement).closest(".sidebar")?.getBoundingClientRect().width ||
          sidebarWidth;
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setSidebarWidth(currentWidth - 16);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          setSidebarWidth(currentWidth + 16);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          resetSidebarWidth();
        }
      }}
    >
      <div className="sidebar-resize-handle__bar" />
    </div>
  );
}

export const SidebarResizeHandle = memo(SidebarResizeHandleBase);
export default SidebarResizeHandle;
