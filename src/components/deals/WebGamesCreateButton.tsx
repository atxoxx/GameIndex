import { useState } from "react";
import { Sparkles } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useLanguage } from "../../context/LanguageContext";
import { useToast } from "../../context/ToastContext";
import type { WebGameSource } from "../../types/webgames";

/**
 * Entry point to a portal's hosted creation mode (currently Spawn's Savi
 * builder). The builder is a full site that refuses framing, so the main
 * process opens it in a dedicated reusable window with the player's session.
 */
export default function WebGamesCreateButton({ source }: { source: WebGameSource }) {
  const { t } = useLanguage();
  const { showToast } = useToast();
  const [busy, setBusy] = useState(false);

  const open = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await invoke("open_webgame_creator", { source });
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : t("webgames.createFailed"),
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className="webgames-create-btn"
      onClick={() => void open()}
      disabled={busy}
      title={t("webgames.createGame")}
    >
      <Sparkles size={14} aria-hidden="true" />
      {busy ? t("webgames.createOpening") : t("webgames.createGame")}
    </button>
  );
}
