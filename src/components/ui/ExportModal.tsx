import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Copy, Download, X } from "lucide-react";
import { Button } from "./Button";
import { SegmentedControl } from "./SegmentedControl";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import {
  COMMON_EXPORT_FORMATS,
  EXPORT_FORMATS,
  defaultExportBase,
  type ExportFormatId,
} from "../../export/types";
import { copyExportContent, saveExportFile } from "../../export/save";
import "./ExportModal.css";

export interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  /** Supported formats, in picker order. */
  formats?: ExportFormatId[];
  defaultFormat?: ExportFormatId;
  /** Editable file name without the extension. */
  filenameBase?: string;
  count?: number;
  countLabel?: string;
  disabled?: boolean;
  /** Show the "Copy" action next to Export. */
  allowCopy?: boolean;
  /** Per-surface option controls; receives the selected format. */
  renderOptions?: (format: ExportFormatId) => ReactNode;
  /** Optional live preview of the built content. */
  preview?: (format: ExportFormatId) => string | null;
  /** Builds the text written or copied for the selected format. */
  onBuild: (format: ExportFormatId) => string | Promise<string>;
}

export function ExportModal({
  open,
  onClose,
  title,
  subtitle,
  formats = COMMON_EXPORT_FORMATS,
  defaultFormat,
  filenameBase,
  count,
  countLabel,
  disabled = false,
  allowCopy = true,
  renderOptions,
  preview,
  onBuild,
}: ExportModalProps) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const formatOptions = formats.length > 0 ? formats : COMMON_EXPORT_FORMATS;
  const [format, setFormat] = useState<ExportFormatId>(
    defaultFormat ?? formatOptions[0],
  );
  const [name, setName] = useState(
    filenameBase ?? defaultExportBase("export"),
  );
  const [busy, setBusy] = useState(false);
  const [autoPreview, setAutoPreview] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const onBuildRef = useRef(onBuild);
  onBuildRef.current = onBuild;

  const spec = EXPORT_FORMATS[format];

  // Surfaces rarely need a bespoke preview: build the real content for the
  // selected format so the dialog always shows what will be written.
  useEffect(() => {
    if (!open || preview) {
      setAutoPreview(null);
      return;
    }
    let cancelled = false;
    setAutoPreview(null);
    Promise.resolve()
      .then(() => onBuildRef.current(format))
      .then((content) => {
        if (!cancelled) setAutoPreview(content);
      })
      .catch(() => {
        if (!cancelled) setAutoPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, format, preview]);

  useEffect(() => {
    if (!open) return;
    setFormat(defaultFormat ?? formatOptions[0]);
    setName(filenameBase ?? defaultExportBase("export"));
    setBusy(false);
    const timer = window.setTimeout(() => {
      nameRef.current?.focus();
      nameRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
    // Reset only when the modal opens; the surface's option state drives the
    // rest through renderOptions/onBuild.
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  const previewText = useMemo(() => {
    let raw: string | null = null;
    if (preview) {
      try {
        raw = preview(format);
      } catch {
        raw = null;
      }
    } else {
      raw = autoPreview;
    }
    if (raw == null) return null;
    const limit = 12_000;
    return raw.length > limit ? `${raw.slice(0, limit)}\n…` : raw;
  }, [preview, format, autoPreview]);

  if (!open) return null;

  const empty = count === 0;
  const blocked = busy || disabled || empty;

  const build = async (): Promise<string | null> => {
    try {
      return await onBuild(format);
    } catch (error) {
      showToast(t("export.failed", { error: String(error) }), "error");
      return null;
    }
  };

  const handleExport = async () => {
    if (blocked) return;
    setBusy(true);
    try {
      const content = await build();
      if (content == null) return;
      if (!content.trim()) {
        showToast(t("export.empty"), "info");
        return;
      }
      const result = await saveExportFile({
        filenameBase: name || defaultExportBase("export"),
        format,
        content,
        title: t("export.saveTitle", { name: title }),
        fileTypeLabel: t("export.fileType", {
          format: t(spec.labelKey),
        }),
      });
      if (!result.saved) return;
      showToast(t("export.saved", { name: result.name }), "success");
      onClose();
    } catch (error) {
      showToast(t("export.failed", { error: String(error) }), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (blocked) return;
    setBusy(true);
    try {
      const content = await build();
      if (content == null) return;
      if (!content.trim()) {
        showToast(t("export.empty"), "info");
        return;
      }
      const copied = await copyExportContent(content);
      showToast(
        copied
          ? t("export.copied", { format: t(spec.labelKey) })
          : t("common.copyFailed"),
        copied ? "success" : "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="modal-backdrop export-modal-backdrop"
      onMouseDown={() => {
        if (!busy) onClose();
      }}
    >
      <div
        className="modal export-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-header-icon" aria-hidden="true">
            <Download size={18} />
          </div>
          <div className="modal-header-text">
            <h2 id="export-modal-title" className="modal-title">
              {title}
            </h2>
            {subtitle && <p className="modal-subtitle">{subtitle}</p>}
          </div>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            disabled={busy}
            leftIcon={<X size={15} />}
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={onClose}
          />
        </div>

        <div className="modal-body export-modal__body">
          <section className="export-modal__section">
            <span className="export-modal__label">{t("export.format")}</span>
            <SegmentedControl
              options={formatOptions.map((id) => ({
                value: id,
                label: t(EXPORT_FORMATS[id].labelKey),
                disabled: busy,
              }))}
              value={format}
              onChange={setFormat}
              ariaLabel={t("export.format")}
            />
          </section>

          <section className="export-modal__section">
            <label className="export-modal__label" htmlFor="export-modal-name">
              {t("export.filename")}
            </label>
            <div className="export-modal__filename">
              <input
                id="export-modal-name"
                ref={nameRef}
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void handleExport();
                }}
                spellCheck={false}
                autoComplete="off"
              />
              <span className="export-modal__suffix">.{spec.extension}</span>
            </div>
          </section>

          {renderOptions?.(format)}

          {previewText != null && previewText.trim() !== "" && (
            <section className="export-modal__section">
              <span className="export-modal__label">{t("export.preview")}</span>
              <pre className="export-modal__preview" tabIndex={0}>
                {previewText}
              </pre>
            </section>
          )}

          {empty && <p className="export-modal__hint">{t("export.empty")}</p>}
        </div>

        <div className="modal-footer">
          <span className="modal-footer-count">
            {countLabel ?? (count != null ? t("export.items", { count }) : "")}
          </span>
          <div className="modal-footer-actions">
            {allowCopy && (
              <Button
                variant="secondary"
                size="sm"
                disabled={blocked}
                leftIcon={<Copy size={13} />}
                onClick={() => void handleCopy()}
              >
                {t("export.copy")}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={blocked}
              isLoading={busy}
              leftIcon={<Download size={13} />}
              onClick={() => void handleExport()}
            >
              {t("export.button")}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default ExportModal;
