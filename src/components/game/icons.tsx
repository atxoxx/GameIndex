import type { SVGProps } from "react";

/**
 * Inline icon set for the Game page overview cards.
 *
 * All icons follow the same Feather/Solar style (24x24 viewBox,
 * 1.5px stroke, currentColor) so they read as a coherent set
 * across cards. Adding a new icon: drop a const here that mirrors
 * the prop signature below.
 *
 * Icons are designed to be visually balanced at 14-18px display
 * size — the parent component controls final sizing.
 */

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function BaseIcon({
  size = 16,
  children,
  ...props
}: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export function IconPlatform({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
    </BaseIcon>
  );
}

export function IconCheck({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="20 6 9 17 4 12" />
    </BaseIcon>
  );
}

export function IconX({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </BaseIcon>
  );
}

export function IconClock({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </BaseIcon>
  );
}

export function IconCalendar({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <line x1="16" y1="2" x2="16" y2="6" />
      <line x1="8" y1="2" x2="8" y2="6" />
      <line x1="3" y1="10" x2="21" y2="10" />
    </BaseIcon>
  );
}

export function IconHardDrive({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <line x1="22" y1="12" x2="2" y2="12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z" />
      <line x1="6" y1="16" x2="6.01" y2="16" />
      <line x1="10" y1="16" x2="10.01" y2="16" />
    </BaseIcon>
  );
}

export function IconUser({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </BaseIcon>
  );
}

export function IconUsers({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </BaseIcon>
  );
}

export function IconBuilding({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="4" y="2" width="16" height="20" rx="2" />
      <path d="M9 22v-4h6v4" />
      <path d="M8 6h.01M16 6h.01M8 10h.01M16 10h.01M8 14h.01M16 14h.01" />
    </BaseIcon>
  );
}

export function IconBookOpen({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
      <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </BaseIcon>
  );
}

export function IconCollection({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
      <line x1="12" y1="22.08" x2="12" y2="12" />
    </BaseIcon>
  );
}

export function IconStar({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </BaseIcon>
  );
}

export function IconLayers({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </BaseIcon>
  );
}

export function IconImage({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </BaseIcon>
  );
}

export function IconVideo({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polygon points="23 7 16 12 23 17 23 7" />
      <rect x="1" y="5" width="15" height="14" rx="2" />
    </BaseIcon>
  );
}

export function IconFileText({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
    </BaseIcon>
  );
}

export function IconLink({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </BaseIcon>
  );
}

export function IconShield({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </BaseIcon>
  );
}

export function IconGlobe({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </BaseIcon>
  );
}

/** Folded-map glyph for the Game/Store page's MapGenie Map tab. */
export function IconMap({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6" />
      <line x1="8" y1="2" x2="8" y2="18" />
      <line x1="16" y1="6" x2="16" y2="22" />
    </BaseIcon>
  );
}

export function IconTrendUp({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
      <polyline points="17 6 23 6 23 12" />
    </BaseIcon>
  );
}

export function IconInfo({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </BaseIcon>
  );
}

export function IconPlay({ size, ...p }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      {...p}
    >
      <polygon points="5 3 19 12 5 21 5 3" />
    </svg>
  );
}

export function IconDownload({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </BaseIcon>
  );
}

export function IconTag({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
      <line x1="7" y1="7" x2="7.01" y2="7" />
    </BaseIcon>
  );
}

/**
 * Rotate-cw glyph used by the InfoKpiCard's "Check for updates"
 * button. Spins via CSS (`.info-refresh-btn__icon--spin`) while the
 * per-game version check is in flight.
 */
export function IconRefresh({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </BaseIcon>
  );
}

/**
 * Folder glyph used by the executable-path click target inside the
 * InfoKpiCard. Paired with IconExternalLink to nudge the user toward
 * "click to open in OS file manager" rather than "click to launch".
 */
export function IconFolder({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
    </BaseIcon>
  );
}

/**
 * External-link arrow (northeast). Slides into view on hover behind
 * the path text to telegraph "this leaves the app" without forcing
 * the user to read a label.
 */
export function IconExternalLink({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </BaseIcon>
  );
}

/**
 * Chevron-down glyph — used as the rotation indicator inside the
 * AboutSection's collapse/expand toggle. The toggle button
 * rotates it 180° via CSS (`.about-section__toggle-chevron--collapsed`)
 * when the section is collapsed, giving the user the same
 * "open / close door" affordance used by SidebarPopover and
 * other collapse-y controls across the app. 1.75px stroke keeps
 * it visually balanced with the surrounding Feather-style icons.
 */
export function IconChevronDown({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="6 9 12 15 18 9" />
    </BaseIcon>
  );
}

export function IconChevronLeft({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="15 18 9 12 15 6" />
    </BaseIcon>
  );
}

export function IconChevronRight({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="9 18 15 12 9 6" />
    </BaseIcon>
  );
}

export function IconCopy({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </BaseIcon>
  );
}

/**
 * Pencil / edit glyph used as the hover-only affordance on the
 * Size KPI tile in `InfoKpiCard`. The icon stays invisible until
 * the user hovers (or keyboard-focuses) the clickable tile — the
 * resting state stays clean, no permanent "Click to edit"
 * instructional text fighting for attention with the actual size
 * value. Stroke-width bumped from the BaseIcon default 1.75 to 2
 * for this icon so the pencil tip and diagonal stroke read at the
 * 12px display size used in the tile's `trailing` slot.
 */
export function IconPencil({ size, ...p }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...p}
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </svg>
  );
}

/**
 * Cpu glyph for the System Requirements card's "Processor" row.
 * Mirrors the IconHardDrive visual weight so both rows feel
 * balanced when rendered next to each other.
 */
export function IconCpu({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <rect x="9" y="9" width="6" height="6" />
      <line x1="9" y1="1" x2="9" y2="4" />
      <line x1="15" y1="1" x2="15" y2="4" />
      <line x1="9" y1="20" x2="9" y2="23" />
      <line x1="15" y1="20" x2="15" y2="23" />
      <line x1="20" y1="9" x2="23" y2="9" />
      <line x1="20" y1="14" x2="23" y2="14" />
      <line x1="1" y1="9" x2="4" y2="9" />
      <line x1="1" y1="14" x2="4" y2="14" />
    </BaseIcon>
  );
}

/**
 * Memory-stick glyph (RAM) for the System Requirements card's
 * "Memory" row. Two slim rectangles evoke a DIMM module.
 */
export function IconMemory({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="2" y="6" width="20" height="12" rx="1" />
      <line x1="6" y1="10" x2="6" y2="14" />
      <line x1="10" y1="10" x2="10" y2="14" />
      <line x1="14" y1="10" x2="14" y2="14" />
      <line x1="18" y1="10" x2="18" y2="14" />
    </BaseIcon>
  );
}

/**
 * GPU glyph for the System Requirements card's "Graphics" row.
 * Stylised card with a fan-blade circle — reads at 14-16px
 * while keeping the same Feather-style stroke weight as the
 * rest of the icon set.
 */
export function IconGpu({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <circle cx="8" cy="12" r="2" />
      <path d="M8 10 L8 7" />
      <path d="M8 14 L8 17" />
      <line x1="14" y1="9" x2="20" y2="9" />
      <line x1="14" y1="15" x2="20" y2="15" />
      <line x1="14" y1="12" x2="18" y2="12" />
    </BaseIcon>
  );
}

/**
 * Operating-system glyph (a rounded rectangle framing three
 * overlapping horizontal bars) for the System Requirements card's
 * "OS" row. Abstract on purpose — works for Windows / macOS /
 * Linux without platform bias.
 */
export function IconOs({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="3" y="4" width="18" height="14" rx="2" />
      <line x1="3" y1="9" x2="21" y2="9" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="16" x2="13" y2="16" />
    </BaseIcon>
  );
}

/**
 * Game-controller glyph for the System Requirements card's
 * "Additional Notes" row (Steam often notes controller support
 * here). Also doubles as a sensible fallback icon for the VR
 * Support row when the controller is what's required.
 */
export function IconGamepad({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <line x1="6" y1="11" x2="10" y2="11" />
      <line x1="8" y1="9" x2="8" y2="13" />
      <line x1="15" y1="12" x2="15.01" y2="12" />
      <line x1="18" y1="10" x2="18.01" y2="10" />
      <path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258A4 4 0 0 0 17.32 5z" />
    </BaseIcon>
  );
}

/**
 * Headset glyph for the System Requirements card's "VR Support"
 * row. Reads as a VR headset specifically (front-facing band
 * with two lenses) rather than headphones so the user
 * immediately knows the spec relates to immersive hardware.
 */
export function IconVrHeadset({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M3 12a9 9 0 0 1 18 0v3a3 3 0 0 1-3 3h-1a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2h2" />
      <path d="M21 12v3a3 3 0 0 1-3 3" />
      <path d="M3 12v3a3 3 0 0 0 3 3h1a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2H5" />
      <circle cx="8" cy="12" r="1" />
      <circle cx="16" cy="12" r="1" />
    </BaseIcon>
  );
}

/**
 * Network-globe glyph for the System Requirements card's
 * "Network" row. Same primitive as `IconGlobe` but rendered with
 * the System Requirements card's smaller `size` slot in mind
 * (the existing `IconGlobe` reads as "worldwide content" — this
 * variant reads more as "online connectivity required").
 */
export function IconNetwork({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3a14 14 0 0 1 0 18" />
      <path d="M12 3a14 14 0 0 0 0 18" />
    </BaseIcon>
  );
}

/**
 * Speaker-glyph for the System Requirements card's "Sound Card"
 * row. A simple left-facing speaker with two emitted sound
 * waves — universally readable at 12-14px.
 */
export function IconSoundCard({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M11 5 6 9H2v6h4l5 4z" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </BaseIcon>
  );
}

export function IconOverview({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
    </BaseIcon>
  );
}

export function IconActivity({ size, ...p }: IconProps) {  return (
    <BaseIcon size={size} {...p}>
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </BaseIcon>
  );
}

export function IconTrophy({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
      <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
      <path d="M4 22h16" />
      <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
      <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
      <path d="M18 2H6v7a6 6 0 0 0 12 0V2z" />
    </BaseIcon>
  );
}

export function IconWrench({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
    </BaseIcon>
  );
}

export function IconMessageSquare({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </BaseIcon>
  );
}

/**
 * Newspaper glyph for the Game page's News tab. Two folded sheets
 * with a headline + body lines — reads as "news about this game"
 * next to the other Feather-style tab icons.
 */
export function IconNewspaper({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2" />
      <path d="M18 14h-8" />
      <path d="M15 18h-5" />
      <path d="M10 6h8v4h-8V6Z" />
    </BaseIcon>
  );
}

export function IconMaximize({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
    </BaseIcon>
  );
}

export function IconSteam({ size = 16, ...p }: IconProps) {
  return (
    <BaseIcon size={size} fill="currentColor" strokeWidth="0" {...p}>
      <path d="M11.979 0C5.678 0 .511 4.86.022 11.037l6.432 2.658c.545-.371 1.203-.59 1.912-.59.063 0 .125.004.188.006l2.861-4.142V8.91c0-2.495 2.028-4.524 4.524-4.524 2.494 0 4.524 2.031 4.524 4.527s-2.03 4.525-4.524 4.525h-.105l-4.076 2.911c0 .052.004.105.004.159 0 1.875-1.515 3.396-3.39 3.396-1.635 0-3.016-1.173-3.331-2.727L.436 15.27C1.862 20.307 6.486 24 11.979 24c6.627 0 11.999-5.373 11.999-12S18.605 0 11.979 0zM7.54 18.21l-1.473-.61c.262.543.714.999 1.314 1.25 1.297.539 2.793-.076 3.332-1.375.263-.63.264-1.319.005-1.949s-.75-1.121-1.377-1.383c-.624-.26-1.29-.249-1.878-.03l1.523.63c.956.4 1.409 1.5 1.009 2.455-.397.957-1.497 1.41-2.454 1.012H7.54zm11.415-9.303c0-1.662-1.353-3.015-3.015-3.015-1.665 0-3.015 1.353-3.015 3.015 0 1.665 1.35 3.015 3.015 3.015 1.663 0 3.015-1.35 3.015-3.015zm-5.273-.005c0-1.252 1.013-2.266 2.265-2.266 1.249 0 2.266 1.014 2.266 2.266 0 1.251-1.017 2.265-2.266 2.265-1.253 0-2.265-1.014-2.265-2.265z" />
    </BaseIcon>
  );
}

export function IconDlc({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="m7.5 4.27 9 5.15" />
      <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
      <path d="m3.3 7 8.7 5 8.7-5" />
      <path d="M12 22V12" />
    </BaseIcon>
  );
}

export function IconFamily({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </BaseIcon>
  );
}

/** Overflow glyph (three dots) for the quick-actions trigger. */
export function IconMore({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </BaseIcon>
  );
}

/** Trash glyph for destructive menu actions (remove game). */
export function IconTrash({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </BaseIcon>
  );
}

/** YouTube glyph for external trailer links. */
export function IconYoutube({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M22.54 6.42a2.78 2.78 0 0 0-1.94-2C18.88 4 12 4 12 4s-4.88 0-6.6.46a2.78 2.78 0 0 0-1.94 2C3 8.24 3 12 3 12s0 3.76.46 5.54a2.78 2.78 0 0 0 1.94 2c1.72.46 6.6.46 6.6.46s4.88 0 6.6-.46a2.78 2.78 0 0 0 1.94-2C21 15.76 21 12 21 12s0-3.76-.46-5.58z" />
      <polygon points="9.75 15.02 15.5 11.75 9.75 8.48 9.75 15.02" />
    </BaseIcon>
  );
}

/** Prohibited glyph for "stop tracking / disable" menu states. */
export function IconBan({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <circle cx="12" cy="12" r="10" />
      <line x1="4.9" y1="4.9" x2="19.1" y2="19.1" />
    </BaseIcon>
  );
}

/** Floppy-disk glyph for the Save Backups tab — reads unambiguously as
 *  "save data" next to the other Feather-style tab icons. */
export function IconSave({ size, ...p }: IconProps) {
  return (
    <BaseIcon size={size} {...p}>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </BaseIcon>
  );
}
