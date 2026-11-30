import {
  Compass,
  Flame,
  Gamepad2,
  Joystick,
  Layers,
  Sparkles,
  Telescope,
} from "lucide-react";
import { SubTabs } from "../ui";
import { useLanguage } from "../../context/LanguageContext";
import type { WebGameSource } from "../../types/webgames";

export type WebGamesGroupSource = "all" | "itch" | WebGameSource;

export const WEBGAMES_GROUP_SOURCES: {
  id: WebGamesGroupSource;
  labelKey: string;
  icon: typeof Joystick;
}[] = [
  { id: "all", labelKey: "webgames.source.all", icon: Layers },
  { id: "itch", labelKey: "webgames.source.itch", icon: Joystick },
  { id: "gx", labelKey: "webgames.source.gx", icon: Gamepad2 },
  { id: "newgrounds", labelKey: "webgames.source.newgrounds", icon: Flame },
  { id: "browsercraft", labelKey: "webgames.source.browsercraft", icon: Compass },
  { id: "foundplay", labelKey: "webgames.source.foundplay", icon: Telescope },
  { id: "spawn", labelKey: "webgames.source.spawn", icon: Sparkles },
];

interface WebGamesSourceTabsProps {
  value: WebGamesGroupSource;
  onChange: (source: WebGamesGroupSource) => void;
}

/**
 * The second-level selector inside Deals → Web games. Kept as its own strip so
 * each portal's toolbar below it can change shape without moving the tabs.
 */
export default function WebGamesSourceTabs({ value, onChange }: WebGamesSourceTabsProps) {
  const { t } = useLanguage();
  return (
    <SubTabs
      ariaLabel={t("webgames.sources")}
      value={value}
      onChange={(id) => onChange(id as WebGamesGroupSource)}
      className="webgames-source-tabs"
      items={WEBGAMES_GROUP_SOURCES.map((source) => ({
        id: source.id,
        label: t(source.labelKey),
        icon: source.icon,
      }))}
    />
  );
}
