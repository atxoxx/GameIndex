// BigScreenDocsPage — controller-first user guide for Big Screen Mode.
//
// Two views over the SAME content as the desktop DocsPage (the `docs.*`
// i18n keys — each topic is `docs.<id>.title` + `docs.<id>.body`, with
// the English pack always loaded alongside so `translate()` falls back
// cleanly), reusing the shared block parser from
// `src/components/docs/docsContent.tsx` so the two pages can never drift.
//
//   1. List view: categories → topic titles, every row a registered
//      `useFocusable` stop (D-pad navigable, A/Enter opens).
//   2. Article view: the single selected topic. Its headings are
//      exposed as focusable section stops that scroll the heading into
//      view (scoped section-stop scrolling). Links and code-copy
//      buttons inside the parsed body are NOT registered focusables —
//      the shared parser renders plain elements, so they stay
//      mouse/touch-only here. B returns to the list.
//
// `?article=<id>` deep links open that article directly.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useLanguage } from "../../context/LanguageContext";
import { useDocsDictionary } from "../../hooks/useDocsDictionary";
import { useFocusable } from "../../hooks/useFocusable";
import { useGamepadActions } from "../../hooks/GamepadProvider";
import { translate } from "../../i18n";
import {
  DOC_CATEGORIES,
  DocBody,
  extractHeadings,
  findSubcategoryById,
  type DocSubcategory,
} from "../docs/docsContent";
import BigScreenBackHeader from "./BigScreenBackHeader";

function useTopicTitle(sub: DocSubcategory): string {
  const { t } = useLanguage();
  const key = `docs.${sub.id}.title`;
  const val = t(key);
  return val && val !== key ? val : sub.title;
}

function TopicRow({
  sub,
  onOpen,
}: {
  sub: DocSubcategory;
  onOpen: (id: string) => void;
}) {
  const title = useTopicTitle(sub);
  const focusProps = useFocusable(() => onOpen(sub.id));
  return (
    <button
      type="button"
      className="bigscreen-docs-topic-row"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--bs-space-1)",
        width: "100%",
        textAlign: "left",
        padding: "var(--bs-space-3) var(--bs-space-4)",
        borderRadius: "var(--bs-radius-md)",
        border: "1px solid var(--bs-border-soft)",
        background: "var(--bs-surface-1)",
        color: "var(--bs-text)",
        cursor: "pointer",
        font: "inherit",
      }}
      {...focusProps}
    >
      <span style={{ fontWeight: "var(--bs-weight-bold)" }}>{title}</span>
      <span
        style={{
          color: "var(--bs-text-dim)",
          fontSize: "var(--bs-text-sm)",
          lineHeight: 1.45,
        }}
      >
        {sub.summary}
      </span>
    </button>
  );
}

function HeadingStop({ title, headingId }: { title: string; headingId: string }) {
  const focusProps = useFocusable(() => {
    document.getElementById(headingId)?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  return (
    <button
      type="button"
      style={{
        padding: "var(--bs-space-2) var(--bs-space-3)",
        borderRadius: "var(--bs-radius-md)",
        border: "1px solid var(--bs-border-soft)",
        background: "var(--bs-surface-1)",
        color: "var(--bs-text)",
        cursor: "pointer",
        font: "inherit",
        fontSize: "var(--bs-text-sm)",
      }}
      {...focusProps}
    >
      {title}
    </button>
  );
}

function ArticleView({ sub, onBack }: { sub: DocSubcategory; onBack: () => void }) {
  const { t, language } = useLanguage();
  const navigate = useNavigate();
  const { registerBackHandler } = useGamepadActions();
  const title = useTopicTitle(sub);

  const bodyKey = `docs.${sub.id}.body`;
  const localizedBody = t(bodyKey);
  const body = localizedBody && localizedBody !== bodyKey ? localizedBody : "";
  const headings = useMemo(() => extractHeadings(body), [body]);

  const isEnglishFallback = useMemo(() => {
    if (language === "en") return false;
    const english = translate(bodyKey, "en");
    if (!english || english === bodyKey) return false;
    return translate(bodyKey, language) === english;
  }, [bodyKey, language]);

  // B button returns to the topic list.
  useEffect(() => registerBackHandler(onBack), [registerBackHandler, onBack]);

  const sectionField = useFocusable(() => {});

  return (
    <div className="bigscreen-library-dashboard">
      <BigScreenBackHeader title={title} subtitle={t("docs.subtitle")} onBack={onBack} />
      <div className="bigscreen-dashboard-scrollable-content bigscreen-docs-content">
        {isEnglishFallback && (
          <p style={{ color: "var(--bs-text-dim)", margin: 0 }}>
            Not translated yet — showing English
          </p>
        )}
        {headings.length > 0 && (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "var(--bs-space-2)",
            }}
            aria-label={t("docs.onThisPage")}
          >
            {headings.map((h) => (
              <HeadingStop key={h.id} title={h.title} headingId={h.id} />
            ))}
          </div>
        )}
        <section className="bigscreen-docs-section" {...sectionField}>
          <h2>{title}</h2>
          <DocBody text={body} locale={language} navigate={navigate} />
        </section>
      </div>
    </div>
  );
}

export default function BigScreenDocsPage() {
  const { t, language } = useLanguage();
  const [searchParams, setSearchParams] = useSearchParams();
  const { ready, switching } = useDocsDictionary();
  const [everReady, setEverReady] = useState(false);
  useEffect(() => {
    if (ready) setEverReady(true);
  }, [ready]);

  const articleParam = searchParams.get("article");
  const paramSub =
    articleParam && findSubcategoryById(articleParam)
      ? findSubcategoryById(articleParam)!
      : null;
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    paramSub ? paramSub.id : null,
  );

  // Honour external ?article= changes (deep links, palette jumps).
  useEffect(() => {
    if (paramSub && paramSub.id !== selectedId) setSelectedId(paramSub.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleParam]);

  const openTopic = useCallback(
    (id: string) => {
      setSelectedId(id);
      setSearchParams({ article: id }, { replace: true });
    },
    [setSearchParams],
  );

  const backToList = useCallback(() => {
    setSelectedId(null);
    setSearchParams({}, { replace: true });
  }, [setSearchParams]);

  const selectedSub = selectedId ? findSubcategoryById(selectedId) ?? null : null;

  if (!ready && !everReady) return null;

  if (selectedSub) {
    return <ArticleView sub={selectedSub} onBack={backToList} />;
  }

  return (
    <div className="bigscreen-library-dashboard" aria-busy={switching || undefined}>
      <BigScreenBackHeader title={t("bigscreen.docs.title")} subtitle={t("docs.subtitle")} />
      <div className="bigscreen-dashboard-scrollable-content bigscreen-docs-content">
        {switching && <p style={{ color: "var(--bs-text-dim)", margin: 0 }}>Loading translation…</p>}
        {DOC_CATEGORIES.map((cat) => {
          const catKey = `docs.cat.${cat.id}`;
          const catVal = t(catKey);
          const catTitle = catVal && catVal !== catKey ? catVal : cat.title;
          // `language` in deps: category titles re-resolve on switch.
          void language;
          return (
            <section key={cat.id} aria-label={catTitle}>
              <h3
                style={{
                  margin: "var(--bs-space-3) 0 var(--bs-space-2)",
                  fontSize: "var(--bs-text-lg)",
                  fontWeight: "var(--bs-weight-bold)",
                  color: "var(--bs-text)",
                }}
              >
                {catTitle}
              </h3>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "var(--bs-space-2)",
                }}
              >
                {cat.subcategories.map((sub) => (
                  <TopicRow key={sub.id} sub={sub} onOpen={openTopic} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
