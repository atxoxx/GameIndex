import { ArrowDownToLine, CheckSquare, FolderSearch, Plus, Store } from "lucide-react";
import { Button } from "../ui";
import { PageHeader } from "../ui/PageHeader";
import { DocsHelpButton } from "../docs/DocsHelp";
import { useLanguage } from "../../context/LanguageContext";
import { formatNumber } from "../../utils/localeFormat";

interface LibraryHeaderProps {
  /** Total games in the library, rendered next to the title. */
  total: number;
  bulkMode: boolean;
  onToggleBulkMode: () => void;
  onImport: () => void;
  onBrowseStore: () => void;
  onExport: () => void;
  /** Folder-scan flow (same as the sidebar's). */
  onScanFolder?: () => void;
}

/**
 * LibraryHeader — the page's title block and page-level actions.
 *
 * Deliberately the only non-sticky row above the fold: the title, the owned
 * game count, and the actions that are not part of the browsing loop
 * (import, store, export, bulk selection). Search, filters, sorting and
 * density live in the sticky command bar below.
 */
export default function LibraryHeader({
  total,
  bulkMode,
  onToggleBulkMode,
  onImport,
  onBrowseStore,
  onExport,
  onScanFolder,
}: LibraryHeaderProps) {
  const { t, language } = useLanguage();

  return (
    <PageHeader
      className="library-header"
      eyebrow={t("library.header.eyebrow")}
      title={
        <>
          <span className="library-header-title">{t("nav.library")}</span>
          <span className="library-header-count" aria-hidden="true">
            {formatNumber(total, language)}
          </span>
        </>
      }
      actions={
        <div className="library-header-actions">
          <DocsHelpButton articleId="library" />

          <Button size="sm" leftIcon={<Plus size={15} />} onClick={onImport}>
            {t("lib.hero.importGames")}
          </Button>

          {onScanFolder && (
            <Button
              size="sm"
              variant="secondary"
              leftIcon={<FolderSearch size={15} />}
              onClick={onScanFolder}
              title={t("library.scanFolder")}
            >
              {t("library.scanFolder")}
            </Button>
          )}

          <Button
            size="sm"
            variant="secondary"
            leftIcon={<Store size={15} />}
            onClick={onBrowseStore}
          >
            {t("lib.hero.browseStore")}
          </Button>

          <Button
            size="sm"
            variant="ghost"
            iconOnly
            title={t("libraryExport.export")}
            aria-label={t("libraryExport.export")}
            onClick={onExport}
          >
            <ArrowDownToLine size={16} />
          </Button>

          <Button
            size="sm"
            variant="ghost"
            iconOnly
            active={bulkMode}
            aria-pressed={bulkMode}
            title={t("storeToolbar.selectMultiple")}
            aria-label={t("storeToolbar.selectMultiple")}
            onClick={onToggleBulkMode}
          >
            <CheckSquare size={16} />
          </Button>
        </div>
      }
    />
  );
}
