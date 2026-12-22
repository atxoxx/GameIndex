import { Fragment, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  Info,
  Minus,
  RefreshCw,
  Wrench,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import type {
  PcgwBlock,
  PcgwFeature,
  PcgwGuide,
  PcgwStatusKind,
} from "../../types/pcgamingwiki";

const URL_SPLIT = /(https?:\/\/[^\s<>"']+)/i;

function openExternal(url: string): void {
  void invoke("open_url", { url }).catch(() => undefined);
}

/** Plain text with bare URLs turned into safe external links. */
export function PcgwText({ text }: { text: string }): ReactNode {
  if (!/https?:\/\//i.test(text)) return text;
  const parts = text.split(new RegExp(URL_SPLIT.source, "gi"));
  return (
    <>
      {parts.map((part, index) => {
        if (!/^https?:\/\//i.test(part)) return <Fragment key={index}>{part}</Fragment>;
        const trailingMatch = /[),.;!?]+$/.exec(part);
        const trailing = trailingMatch ? trailingMatch[0] : "";
        const url = trailing ? part.slice(0, -trailing.length) : part;
        return (
          <Fragment key={index}>
            <a
              href={url}
              className="pcgw-link"
              onClick={(event) => {
                event.preventDefault();
                openExternal(url);
              }}
            >
              {url}
            </a>
            {trailing}
          </Fragment>
        );
      })}
    </>
  );
}

const STATUS_LABEL_KEY: Record<Exclude<PcgwStatusKind, "text">, string> = {
  yes: "pcgw.status.yes",
  no: "pcgw.status.no",
  hackable: "pcgw.status.hackable",
  limited: "pcgw.status.limited",
  na: "pcgw.status.na",
  unknown: "pcgw.status.unknown",
  always: "pcgw.status.always",
  varies: "pcgw.status.varies",
};

const STATUS_ICON: Record<Exclude<PcgwStatusKind, "text">, LucideIcon> = {
  yes: Check,
  no: X,
  hackable: Wrench,
  limited: AlertTriangle,
  na: Minus,
  unknown: Info,
  always: Check,
  varies: RefreshCw,
};

const STATUS_TONE: Record<Exclude<PcgwStatusKind, "text">, string> = {
  yes: "success",
  no: "danger",
  hackable: "accent",
  limited: "warning",
  na: "muted",
  unknown: "muted",
  always: "success",
  varies: "info",
};

export function PcgwStatusBadge({
  value,
  status,
  iconOnly = false,
}: {
  value: string;
  status: PcgwStatusKind;
  iconOnly?: boolean;
}) {
  const { t } = useLanguage();
  if (status === "text") {
    if (!value) return null;
    return <span className="pcgw-feature__value">{value}</span>;
  }
  const Icon = STATUS_ICON[status];
  const label = t(STATUS_LABEL_KEY[status]);
  if (iconOnly) {
    return (
      <span
        className={`pcgw-status pcgw-status--icon pcgw-status--${STATUS_TONE[status]}`}
        title={value && status !== "unknown" ? `${label} — ${value}` : label}
        aria-label={label}
      >
        <Icon size={14} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className={`pcgw-status pcgw-status--${STATUS_TONE[status]}`}>
      <Icon size={12} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function PcgwFeatureRow({ feature }: { feature: PcgwFeature }) {
  const longText = feature.status === "text" && feature.value.length > 36;
  const showBadge = Boolean(feature.value) || feature.status !== "unknown";
  return (
    <div className={`pcgw-feature${longText ? " pcgw-feature--long" : ""}`}>
      <div className="pcgw-feature__main">
        <span className="pcgw-feature__label">{feature.label}</span>
        {!longText && (
          <div className="pcgw-feature__right">
            {showBadge ? (
              <PcgwStatusBadge value={feature.value} status={feature.status} />
            ) : null}
            {feature.extras?.map((extra, index) => (
              <span key={`${extra.label}-${index}`} className="pcgw-feature__extra">
                <span className="pcgw-feature__extra-label">{extra.label}</span>
                <span>{extra.value}</span>
              </span>
            ))}
          </div>
        )}
      </div>
      {longText && showBadge && (
        <div className="pcgw-feature__long-value">
          <PcgwStatusBadge value={feature.value} status={feature.status} />
        </div>
      )}
      {feature.notes && (
        <p className="pcgw-feature__notes">
          <PcgwText text={feature.notes} />
        </p>
      )}
    </div>
  );
}

export function PcgwFeatureGrid({
  features,
  columns = 2,
}: {
  features: PcgwFeature[];
  columns?: 1 | 2;
}) {
  if (features.length === 0) return null;
  return (
    <div className={`pcgw-feature-grid pcgw-feature-grid--cols-${columns}`}>
      {features.map((feature) => (
        <PcgwFeatureRow key={feature.key} feature={feature} />
      ))}
    </div>
  );
}

function BlockNote({ tone, text }: { tone: "info" | "good" | "bad" | "neutral"; text: string }) {
  const Icon =
    tone === "good"
      ? CheckCircle2
      : tone === "bad"
        ? XCircle
        : tone === "neutral"
          ? BookOpen
          : Info;
  return (
    <div className={`pcgw-note pcgw-note--${tone}`}>
      <span className="pcgw-note__icon" aria-hidden="true">
        <Icon size={15} />
      </span>
      <div className="pcgw-note__text">
        <PcgwText text={text} />
      </div>
    </div>
  );
}

export function PcgwBlocks({ blocks }: { blocks: PcgwBlock[] }) {
  if (blocks.length === 0) return null;
  return (
    <div className="pcgw-blocks">
      {blocks.map((block, index) => {
        if (block.kind === "paragraph") {
          return (
            <p key={index} className="pcgw-block__paragraph">
              <PcgwText text={block.text} />
            </p>
          );
        }
        if (block.kind === "note") {
          return <BlockNote key={index} tone={block.tone} text={block.text} />;
        }
        if (block.kind === "list") {
          const ListTag = block.ordered ? "ol" : "ul";
          return (
            <ListTag
              key={index}
              className={`pcgw-block__list${block.ordered ? " pcgw-block__list--ordered" : ""}`}
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <PcgwText text={item} />
                </li>
              ))}
            </ListTag>
          );
        }
        return (
          <div key={index} className="pcgw-fixbox">
            {block.title && (
              <div className="pcgw-fixbox__head">
                <span className="pcgw-fixbox__icon" aria-hidden="true">
                  <Wrench size={14} />
                </span>
                <span className="pcgw-fixbox__title">
                  <PcgwText text={block.title} />
                </span>
              </div>
            )}
            {block.body.length > 0 && (
              <div className="pcgw-fixbox__body">
                <PcgwBlocks blocks={block.body} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PcgwGuides({ guides }: { guides: PcgwGuide[] }) {
  if (guides.length === 0) return null;
  return (
    <div className="pcgw-guides">
      {guides.map((guide, index) => (
        <details key={`${guide.title}-${index}`} className="pcgw-guide" open>
          <summary className="pcgw-guide__summary">{guide.title}</summary>
          <div className="pcgw-guide__body">
            <PcgwBlocks blocks={guide.blocks} />
          </div>
        </details>
      ))}
    </div>
  );
}

/** Icon-only status cell used by the localization table. */
export function PcgwStatusCell({
  value,
  status,
}: {
  value: string;
  status: PcgwStatusKind;
}) {
  if (status === "text") {
    return <span className="pcgw-feature__value">{value || "—"}</span>;
  }
  return <PcgwStatusBadge value={value} status={status} iconOnly />;
}

export function PcgwInlineBadge({ children, tone = "muted" }: { children: ReactNode; tone?: string }) {
  return <span className={`pcgw-pill pcgw-pill--${tone}`}>{children}</span>;
}
