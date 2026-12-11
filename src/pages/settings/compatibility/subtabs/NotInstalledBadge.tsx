import { useLanguage } from "../../../../context/LanguageContext";
import { Badge } from "../../../../components/ui";

/**
 * "Not installed" caveat for an optional Linux tool toggle, driven by the
 * existing LinuxSystemStatus availability flags. Renders nothing while the
 * status is still loading (undefined) or when the tool is available (true);
 * the toggle itself stays fully usable either way.
 */
export function NotInstalledBadge({ available }: { available: boolean | undefined }) {
  const { t } = useLanguage();
  if (available !== false) return null;
  return (
    <Badge
      variant="warning"
      style={{ marginInlineStart: "var(--space-2xs)", verticalAlign: "middle" }}
    >
      {t("compatibility.notInstalled")}
    </Badge>
  );
}
