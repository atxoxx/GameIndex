import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Game, RichAboutPayload, AboutBundle } from "../../types/game";
import { IconFileText, IconLink, IconChevronDown } from "./icons";
import { useBigScreen } from "../../context/BigScreenContext";
import { useFocusable } from "../../hooks/useFocusable";
import { useLanguage } from "../../context/LanguageContext";
import { UI_LANGUAGES, steamCodeForUi } from "../../i18n/languages";
import { FlagIcon } from "../ui";
import { sanitizeRichHtml } from "../../utils/sanitizeHtml";
import { getAboutBundle } from "../../utils/aboutBundle";
import { deferAfterDelayToIdle } from "../../utils/idle";

/**
 * AboutSection
 *
 *  Main-column "About" card. Sourced Steam-first (HTML body with
 *  embedded GIFs/images + `movies[]` trailers) via the
 *  `get_about_section` Tauri command; falls back to IGDB plain
 *  text when Steam is unavailable.
 *
 *  Collapse behaviour:
 *   - **Collapsed by default** with a peek of the first paragraph.
 *     A `max-height` clip on `.about-section__body-clip` shows the
 *     top of the prose + a bottom mask fade — the user always
 *     sees "what this section is about" without clicking.
 *   - The "Show about" / "Hide about" toggle sits **bottom-centre**
 *     of the card (not the header) so it reads as the section's
 *     primary action, mirroring the universal "Show More" pattern.
 *   - When the prose has no rich HTML (plain IGDB fallback) the same
 *     peek + Expand applies; only very short blurbs (≤280 chars)
 *     auto-expand without a toggle.
 *   - Heavy children (images, headings, trailers, "View on" link) are
 *     hidden via CSS `display: none` in the collapsed state, which
 *     also removes them from the accessibility tree. So screen
 *     readers hear only the prose peek — matching the visual.
 *     Combined with the toggle button's `aria-expanded` +
 *     `aria-controls`, SC users can navigate state deliberately
 *     instead of sifting through dozens of `<img>` alt texts.
 *
 *  Rendering behaviour:
 *   - Self-fetches once per identity key (`steamAppId | slug | name`).
 *     Re-fetches when any of those change (rare but possible after
 *     metadata enrichment resolves the steamAppId post-mount).
 *   - Last-write-wins render guards prevent the latest fetch's
 *     payload being overwritten by a stale in-flight one.
 *   - Renders Steam `about_html` inside a sanitized container
 *     via `dangerouslySetInnerHTML`. The shared allowlist sanitizer
 *     (`sanitizeRichHtml`) keeps only known-safe tags/attributes and
 *     http(s) URLs — defence in depth even though Steam's
 *     `about_the_game` field is curated HTML.
 *   - Falls back to the legacy `game.description` field if both
 *     Steam and IGDB come back empty.
 */

interface AboutSectionProps {
  game: Game;
  /** Steam app id — passed in so the section doesn't need to dig
   *  into the Game struct itself; lets callers override (e.g. for
   *  StoreGameDetail which derives the id from websites). */
  steamAppId?: number | null;
  /** IGDB slug — used by StoreGameDetail as a stable identity for
   *  fetch-routing. Forwarded to the Rust side as a fallback
   *  identifier when Steam is unavailable. */
  igdbSlug?: string | null;
  /** Optional user-provided game name override (used when the
   *  section is rendered before the library row has saved its
   *  name). */
  gameNameOverride?: string;
}

/**
 * Compute the human-readable "X paragraphs, Y images hidden" string
 * we render inside the collapsed-state toggle button. Counts
 * `<p>`/`<img>`/`<li>` from the HTML (rough) so the user knows what
 * they'll reveal on click.
 */
function summarisePayload(payload: RichAboutPayload | null): string | null {
  if (!payload) return null;
  const html = payload.aboutHtml || "";
  const pCount = (html.match(/<p\b/gi) ?? []).length;
  const imgCount = (html.match(/<img\b/gi) ?? []).length;
  const bits: string[] = [];
  if (pCount > 0) bits.push(`${pCount} paragraphs`);
  if (imgCount > 0) bits.push(`${imgCount} images`);
  if (bits.length === 0) return null;
  return bits.join(" \u00b7 ");
}

function AboutSection({
  game,
  steamAppId,
  igdbSlug,
  gameNameOverride,
}: AboutSectionProps) {
  const [collapsed, setCollapsed] = useState(true);
  const [bundle, setBundle] = useState<AboutBundle | null>(null);
  const [langOverride, setLangOverride] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const { isBigScreen } = useBigScreen();
  const { language, t } = useLanguage();

  // Resolve the localized payload: prefer the UI language (or a manual
  // override), fall back to the bundle default, then the first entry.
  const selectedCode = langOverride ?? steamCodeForUi(language);
  const payload = useMemo<RichAboutPayload | null>(() => {
    if (!bundle) return null;
    return (
      bundle.byLanguage[selectedCode] ??
      bundle.byLanguage[bundle.defaultLanguage] ??
      Object.values(bundle.byLanguage)[0] ??
      null
    );
  }, [bundle, selectedCode]);

  // Languages actually present in the bundle, for the switcher.
  const availableLangs = useMemo(() => {
    if (!bundle) return [];
    return Object.keys(bundle.byLanguage).filter(
      (c) => bundle.byLanguage[c]?.aboutHtml || bundle.byLanguage[c]?.aboutText,
    );
  }, [bundle]);

  // Steam's about body is a large HTML blob (with embedded media). Sanitizing
  // it — and deriving the peek summary — on every render re-parsed that blob
  // for each state update that lands after the page paints (enrichment, rail
  // cards, palette). Both are pure functions of the selected payload, so do
  // them once per payload instead.
  const safeAboutHtml = useMemo(
    () => (payload?.aboutHtml ? sanitizeRichHtml(payload.aboutHtml) : ""),
    [payload?.aboutHtml],
  );
  const summaryHint = useMemo(() => summarisePayload(payload), [payload]);
  const toggleFocus = useFocusable(() => setCollapsed((c) => !c));
  const fetchCounter = useRef(0);
  // Tracks the identity key we last kicked off a fetch for. If
  // the same key reappears in a re-render, we skip the refetch
  // (the Rust-side cache will satisfy a same-key remount from
  // a fresh component instance). When the key changes (e.g. the
  // parent enriches the game with a real steamAppId post-mount),
  // we re-fetch.
  const lastFetchedKey = useRef<string | null>(null);

  // Resolve the most useful identifiers to build the identity key.
  // Steam id first, game name as the IGDB fallback. Slug is
  // forwarded into the key so two IGDB-slugged games with the
  // same name don't share a fetch slot.
  const identityKey = useMemo(() => {
    const steam = steamAppId ?? game.steamAppId ?? "";
    const name = gameNameOverride ?? game.name ?? "";
    const slug = igdbSlug ?? "";
    return `${steam}|${slug}|${name}`;
  }, [steamAppId, game.steamAppId, gameNameOverride, game.name, igdbSlug]);

  useEffect(() => {
    // Skip refetches when React re-renders with the same identity.
    // `identityKey` already encodes all three backend-identifying
    // inputs (steam + slug + name) so the deps array intentionally
    // lists only it — the individual props never need to change
    // without identityKey changing first.
    if (lastFetchedKey.current === identityKey) return;
    lastFetchedKey.current = identityKey;

    // Reset synchronously so a single render paint doesn't show
    // the previous payload (with a now-stale source pill / movie
    // list) while the new fetch is in flight. The cost is one
    // extra render with `loaded=false`; the benefit is the user
    // never sees numbers/links that don't match the current game.
    setBundle(null);
    setLangOverride(null);
    setLoaded(false);

    const steam = steamAppId ?? game.steamAppId ?? null;
    const name = gameNameOverride ?? game.name ?? null;
    if (!steam) {
      setBundle(null);
      setLoaded(true);
      return;
    }
    const myCounter = ++fetchCounter.current;
    let completed = false;

    const cancelDeferredFetch = deferAfterDelayToIdle(() => {
      getAboutBundle(steam, name)
        .then((result) => {
          // Last-write-wins: ignore a stale response from a prior
          // mount (e.g. user navigated between games quickly).
          if (myCounter !== fetchCounter.current) return;
          completed = true;
          setBundle(result);
          setLoaded(true);
        })
        .catch(() => {
          if (myCounter !== fetchCounter.current) return;
          completed = true;
          setBundle(null);
          setLoaded(true);
        });
    }, 4_000, 4_000);
    return () => {
      cancelDeferredFetch();
      if (fetchCounter.current === myCounter) fetchCounter.current += 1;
      // The deferred fetch was cancelled before it completed (unmount or
      // StrictMode remount): forget the identity key so the remount's
      // effect reschedules instead of hitting the guard above and never
      // fetching at all.
      if (!completed && lastFetchedKey.current === identityKey) {
        lastFetchedKey.current = null;
      }
    };
    // `identityKey` already captures `igdbSlug`; the individual
    // props are listed for clarity / lint-narrowing documentation
    // rather than as load-bearing deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    identityKey,
    steamAppId,
    gameNameOverride,
    game.name,
    game.steamAppId,
  ]);

  // If the fetch returned nothing AND the legacy description
  // field is also empty, hide the section entirely (preserve
  // pre-feature behaviour for games with zero description).
  if (loaded && !payload && !game.description) return null;
  if (!loaded && !game.description) return null;

  // Plain fallback path: no rich payload, only legacy description.
  // Collapses to the same peek + Expand toggle as the rich version so a
  // long IGDB blurb never takes over the column — except very short
  // blurbs, which auto-expand (a toggle for two lines would be noise).
  const plainTextOnly = loaded && !payload?.aboutHtml;
  const plainText = payload?.aboutText ?? game.description ?? "";
  const plainIsShort = plainTextOnly && plainText.trim().length <= 280;
  const effectiveCollapsed = plainIsShort ? false : collapsed;

  const sourceLabel =
    payload?.sourceName ?? (game.metadataSource as string | undefined) ?? null;

  return (
    <section className="game-section about-section">
      <header className="about-section__header">
        <h2 className="game-section-title about-section__title">
          <span className="game-section-title__icon" aria-hidden>
            <IconFileText size={16} />
          </span>
          {t("about.title")}
          {sourceLabel && (
            <span
              className={`about-section__source-pill about-section__source-pill--${payload?.source ?? "manual"}`}
            >
              {t("about.from", { source: sourceLabel })}
            </span>
          )}
        </h2>
        {availableLangs.length > 1 && (
          <div
            className="about-section__lang-switch"
            role="group"
            aria-label={t("common.language")}
            data-rail-id="about-language-flags"
          >
            {availableLangs.map((code) => {
              const meta = UI_LANGUAGES.find((l) => l.steamCode === code);
              const active = code === selectedCode;
              return (
                <AboutLangButton
                  key={code}
                  flag={meta?.flag ?? code}
                  label={meta?.label ?? code}
                  active={active}
                  onSelect={() => setLangOverride(active ? null : code)}
                />
              );
            })}
          </div>
        )}
      </header>

      <div
        className={`about-section__body-clip${effectiveCollapsed ? " about-section__body-clip--collapsed" : " about-section__body-clip--expanded"}`}
      >
      <div
        id="about-section-body"
        className="about-section__body"
      >
        {payload?.aboutHtml ? (
          <div
            className="about-html"
            // Sanitized with the shared allowlist sanitizer. Steam's
            // `about_the_game` field is curated HTML but we still
            // scrub it as defence in depth. The output is intentional.
            dangerouslySetInnerHTML={{ __html: safeAboutHtml }}
          />
        ) : payload?.aboutText || game.description ? (
          <p className="game-description about-section__text">
            {payload?.aboutText ?? game.description}
          </p>
        ) : null}

        {(payload?.sourceUrl || game.metadataUrl) && (
          <SourceLink
            href={payload?.sourceUrl ?? game.metadataUrl ?? "#"}
            source={payload?.sourceName ?? game.metadataSource ?? "source"}
          />
        )}
      </div>
      </div>

      {!plainIsShort && (
        <footer className="about-section__footer">
          <button
            type="button"
            className="about-section__toggle"
            {...(isBigScreen ? toggleFocus : { onClick: () => setCollapsed((c) => !c) })}
            aria-expanded={!effectiveCollapsed}
            aria-controls="about-section-body"
          >
            <span className="about-section__toggle-label">
              {effectiveCollapsed ? t("about.showAbout") : t("about.hideAbout")}
            </span>
            {summaryHint && effectiveCollapsed && (
              <span className="about-section__toggle-hint">{summaryHint}</span>
            )}
            <IconChevronDown
              size={14}
              className={`about-section__toggle-chevron${effectiveCollapsed ? " about-section__toggle-chevron--collapsed" : ""}`}
            />
          </button>
        </footer>
      )}
    </section>
  );
}

function AboutLangButton({
  flag,
  label,
  active,
  onSelect,
}: {
  flag: string;
  label: string;
  active: boolean;
  onSelect: () => void;
}) {
  const focusProps = useFocusable(onSelect);
  return (
    <button
      type="button"
      className={`about-lang-btn${active ? " about-lang-btn--active" : ""}`}
      aria-pressed={active}
      aria-label={label}
      title={label}
      {...focusProps}
    >
      <FlagIcon code={flag} size={16} />
    </button>
  );
}

/** External "View on source" link. A does what a mouse click does — replay
 *  the anchor's own click — so target/rel handling is unchanged. */
function SourceLink({ href, source }: { href: string; source: string }) {
  const { t } = useLanguage();
  const elRef = useRef<HTMLAnchorElement | null>(null);
  const { ref, tabIndex } = useFocusable(() => elRef.current?.click());
  const setRef = useCallback(
    (el: HTMLAnchorElement | null) => {
      elRef.current = el;
      ref(el);
    },
    [ref],
  );
  return (
    <a
      ref={setRef}
      tabIndex={tabIndex}
      className="metadata-source-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <IconLink size={14} />
      {t("about.viewOn", { source })}
    </a>
  );
}

export default memo(AboutSection);
