import { useState, useMemo, useCallback } from "react";
import { Button } from "../ui";
import { formatBytesShort } from "../../types/download";
import { useLanguage } from "../../context/LanguageContext";
import { getFileCategory } from "./helpers";
import type { FileCategoryFilter } from "./types";

export function splitFilePath(name: string): { filename: string; folder: string } {
  const normalized = name.replace(/\\/g, "/");
  const separator = normalized.lastIndexOf("/");
  if (separator < 0) return { filename: normalized, folder: "" };
  return {
    filename: normalized.slice(separator + 1) || normalized,
    folder: normalized.slice(0, separator),
  };
}

export function FileSelection({
  files,
  selectedFiles,
  onChange,
}: {
  files: { name: string; size: number }[];
  selectedFiles: Set<number>;
  onChange: (indices: Set<number>) => void;
}) {
  const { t } = useLanguage();
  const [filter, setFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<FileCategoryFilter>("all");

  const totalBytes = useMemo(() => files.reduce((sum, f) => sum + f.size, 0), [files]);

  const filtered = useMemo(() => {
    return files
      .map((f, i) => ({ file: f, idx: i, category: getFileCategory(f.name) }))
      .filter(({ file, category }) => {
        const matchesQuery = file.name.toLowerCase().includes(filter.toLowerCase());
        if (!matchesQuery) return false;
        if (categoryFilter === "all") return true;
        return category === categoryFilter;
      });
  }, [files, filter, categoryFilter]);

  const handleToggle = (idx: number) => {
    const next = new Set(selectedFiles);
    if (next.has(idx)) next.delete(idx);
    else next.add(idx);
    onChange(next);
  };

  const isFiltered = Boolean(filter) || categoryFilter !== "all";

  // With a filter active, "select all" means the rows on screen; without
  // one it means every file in the release.
  const handleSelectAll = () => {
    if (isFiltered) {
      onChange(new Set(filtered.map(({ idx }) => idx)));
    } else {
      onChange(new Set(files.map((_, i) => i)));
    }
  };
  const handleDeselectAll = () => onChange(new Set());

  // Invert across ALL files, not just the filtered rows.
  const handleInvertSelection = () => {
    const next = new Set<number>();
    files.forEach((_, i) => {
      if (!selectedFiles.has(i)) next.add(i);
    });
    onChange(next);
  };

  // Select core game files (executables, disc images, archives, data)
  const handleSelectMainFiles = useCallback(() => {
    const coreIndices = new Set<number>();
    files.forEach((f, i) => {
      const cat = getFileCategory(f.name);
      if (["executable", "disc", "archive", "data"].includes(cat)) {
        coreIndices.add(i);
      }
    });
    onChange(coreIndices);
  }, [files, onChange]);

  const selectedBytes = useMemo(
    () => files.reduce((sum, f, i) => (selectedFiles.has(i) ? sum + f.size : sum), 0),
    [files, selectedFiles],
  );

  const percentage = totalBytes > 0 ? Math.round((selectedBytes / totalBytes) * 100) : 0;

  const categoryOptions: { id: FileCategoryFilter; label: string }[] = [
    { id: "all", label: t("downloadModal.filterAll") },
    { id: "executable", label: t("downloadFiles.catExecutables") },
    { id: "archive", label: t("downloadFiles.catArchives") },
    { id: "disc", label: t("downloadFiles.catDisc") },
    { id: "media", label: t("downloadFiles.catMedia") },
    { id: "data", label: t("downloadFiles.catData") },
  ];

  const renderFileIcon = (category: ReturnType<typeof getFileCategory>) => {
    switch (category) {
      case "executable":
        return (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
            <line x1="8" y1="21" x2="16" y2="21" />
            <line x1="12" y1="17" x2="12" y2="21" />
          </svg>
        );
      case "archive":
        return (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <polyline points="21 8 21 21 3 21 3 8" />
            <rect x="1" y="3" width="22" height="5" />
            <line x1="10" y1="12" x2="14" y2="12" />
          </svg>
        );
      case "disc":
        return (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="12" cy="12" r="10" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        );
      case "media":
        return (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <polygon points="23 7 16 12 23 17 23 7" />
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
          </svg>
        );
      case "data":
        return (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
          </svg>
        );
      default:
        return (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
          </svg>
        );
    }
  };

  return (
    <div className="dl-file-selector-container">
      <div className="dl-file-selector-hero">
        <div className="dl-file-hero-info">
          <h3 className="dl-file-hero-title">{t("downloadFiles.heading")}</h3>
          <p className="dl-file-hero-desc">{t("downloadFiles.headingHint")}</p>
        </div>

        <div className="dl-file-weight-card">
          <div className="dl-file-weight-top">
            <span className="dl-file-weight-label">
              {t("downloadFiles.ofFilesSelected", { count: selectedFiles.size, total: files.length })}
            </span>
            <span className="dl-file-weight-percent">{percentage}%</span>
          </div>
          <div className="dl-file-weight-count">
            <strong>{selectedFiles.size}</strong>
            <span>/ {files.length}</span>
          </div>
          <div
            className="dl-file-weight-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percentage}
          >
            <div className="dl-file-weight-fill" style={{ width: `${percentage}%` }} />
          </div>
          <span className="dl-file-weight-bytes">
            {t("downloadFiles.bytesOf", {
              loaded: formatBytesShort(selectedBytes),
              total: formatBytesShort(totalBytes),
            })}
          </span>
        </div>
      </div>

      <div className="dl-file-toolbar">
        <div className="dl-file-toolbar-primary">
          <div className="dl-file-search-box">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="dl-file-search-icon">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              placeholder={t("downloadFiles.filterPlaceholder")}
              className="dl-file-search-input"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label={t("downloadFiles.filterAria")}
            />
            {filter && (
              <button
                type="button"
                className="dl-file-search-clear"
                onClick={() => setFilter("")}
                aria-label={t("downloadsFilter.clearSearch")}
              >
                ×
              </button>
            )}
          </div>

          <div className="dl-file-category-pills" role="group" aria-label={t("downloadFiles.filterAria")}>
            {categoryOptions.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`dl-file-cat-pill${categoryFilter === cat.id ? " active" : ""}`}
                aria-pressed={categoryFilter === cat.id}
                onClick={() => setCategoryFilter(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="dl-file-toolbar-secondary">
          <span className="dl-file-result-count">
            {t("downloadModal.totalFiles", { count: filtered.length })}
          </span>
          <div className="dl-file-toolbar-actions">
            <Button variant="ghost" size="sm" onClick={handleSelectMainFiles}>
              {t("downloadFiles.selectMainFiles")}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleSelectAll}>
              {isFiltered ? t("downloadFiles.selectShown") : t("downloadFiles.selectAll")}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleInvertSelection}>
              {t("downloadFiles.invertSelection")}
            </Button>
            <Button variant="ghost" size="sm" onClick={handleDeselectAll}>
              {t("common.clear")}
            </Button>
          </div>
        </div>
      </div>

      <div className="dl-file-table-list scrollable">
        {filtered.length === 0 ? (
          <div className="dl-file-empty">{t("downloadFiles.noMatch")}</div>
        ) : (
          <>
            <div className="dl-file-table-heading" aria-hidden>
              <span />
              <span />
              <span>{t("downloadModal.resolverFile")}</span>
              <span>{t("downloadModal.resolverSize")}</span>
            </div>
            {filtered.map(({ file, idx, category }) => {
              const isChecked = selectedFiles.has(idx);
              const { filename, folder } = splitFilePath(file.name);
              return (
                <label
                  key={idx}
                  className={`dl-file-row${isChecked ? " is-selected" : ""}`}
                >
                  <input
                    type="checkbox"
                    className="dl-file-checkbox"
                    checked={isChecked}
                    onChange={() => handleToggle(idx)}
                    aria-label={file.name}
                  />
                  <div className={`dl-file-type-icon dl-file-type-icon--${category}`}>
                    {renderFileIcon(category)}
                  </div>
                  <span className="dl-file-name-cell" title={file.name}>
                    <span className="dl-file-item-name">{filename}</span>
                    {folder && <span className="dl-file-item-folder">{folder}</span>}
                  </span>
                  <span className="dl-file-item-size">{formatBytesShort(file.size)}</span>
                </label>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
