import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

import { useLanguage } from "../../../../context/LanguageContext";
import { gameDisplayName, type Game } from "../../../../types/game";
import type { Mo2Instance } from "../../../../types/mo2";
import { mergeMo2Instances } from "../../../../utils/mo2Selection";
import { getGameMo2Config } from "../../../../utils/mo2Storage";
import { mo2ErrorText, mo2PathKey } from "../draftMapping";

export interface UseMo2ConfigArgs {
  game: Game;
  markBaseline: (updates: Record<string, unknown>) => void;
}

/**
 * Mod Organizer 2 configuration: instance detection, the four draft fields it
 * owns, folder browsing and instance resolution. Self-contained apart from the
 * shared baseline callback (auto-detected values are not treated as edits).
 */
export function useMo2Config({ game, markBaseline }: UseMo2ConfigArgs) {
  const { t } = useLanguage();

  const [mo2Instances, setMo2Instances] = useState<Mo2Instance[]>([]);
  const [editMo2LaunchEnabled, setEditMo2LaunchEnabled] = useState<boolean>(() => {
    const cfg = getGameMo2Config(game.id);
    return game.mo2LaunchEnabled ?? cfg?.enabled ?? false;
  });
  const [editMo2Profile, setEditMo2Profile] = useState<string>(() => {
    const cfg = getGameMo2Config(game.id);
    return game.mo2Profile || cfg?.profile || "";
  });
  const [editMo2Executable, setEditMo2Executable] = useState<string>(() => {
    const cfg = getGameMo2Config(game.id);
    return game.mo2Executable || cfg?.executable || "";
  });
  const [editMo2InstancePath, setEditMo2InstancePath] = useState<string>(() => {
    const cfg = getGameMo2Config(game.id);
    return game.mo2InstancePath || cfg?.instancePath || "";
  });
  const [mo2InstanceError, setMo2InstanceError] = useState<string | null>(null);
  const [mo2Resolving, setMo2Resolving] = useState(false);

  // Paths that already produced an answer, so blurring an untouched field (or
  // locating the same folder twice) does not hit the backend again.
  const mo2AppliedKeyRef = useRef("");
  const mo2FailedKeyRef = useRef("");
  const mo2PendingKeyRef = useRef("");
  const mo2ResolveSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const preferred = editMo2InstancePath.trim();
    invoke<Mo2Instance[]>("mo2_detect_instances", {
      gamePath: preferred || game.path || "",
      gameName: gameDisplayName(game),
    })
      .then(async (instances) => {
        if (cancelled) return;
        let list = instances || [];
        if (preferred && !list.some((i) => mo2PathKey(i.instancePath) === mo2PathKey(preferred))) {
          try {
            // Detection only scans well-known locations; validate the saved
            // folder directly so a portable instance on another drive survives.
            const saved = await invoke<Mo2Instance>("mo2_resolve_instance", {
              path: preferred,
            });
            if (!cancelled && saved?.instancePath) {
              list = [saved, ...list];
            }
          } catch {
            // The saved folder is no longer an instance; the first pass still
            // gives the user something to pick from.
          }
        }
        if (cancelled) return;
        setMo2Instances(mergeMo2Instances(list));
        const matched = preferred
          ? list.find((i) => mo2PathKey(i.instancePath) === mo2PathKey(preferred))
          : list[0];
        // A saved path detection did not return says nothing about which
        // instance the user meant, so leave the draft alone instead of
        // borrowing the first instance's profile and executable.
        if (!matched) return;
        if (!preferred) {
          setEditMo2InstancePath(matched.instancePath);
          markBaseline({ editMo2InstancePath: matched.instancePath });
        }
        if (!editMo2Profile) {
          const nextProfile = matched.selectedProfile || matched.profiles[0] || "Default";
          setEditMo2Profile(nextProfile);
          markBaseline({ editMo2Profile: nextProfile });
        }
        if (!editMo2Executable && matched.customExecutables && matched.customExecutables.length > 0) {
          setEditMo2Executable(matched.customExecutables[0].title);
          markBaseline({ editMo2Executable: matched.customExecutables[0].title });
        }
      })
      .catch(() => {
        // Detection is best effort; an empty result just means the user has to
        // point at the instance folder by hand.
      });
    return () => {
      cancelled = true;
    };
  }, [game.path, game.name, game.displayName]);

  /** Validate one folder against the backend and adopt its profile/executable. */
  async function resolveMo2Instance(path: string): Promise<Mo2Instance | null> {
    const seq = ++mo2ResolveSeq.current;
    setMo2Resolving(true);
    try {
      const instance = await invoke<Mo2Instance>("mo2_resolve_instance", { path });
      if (seq !== mo2ResolveSeq.current) return null;
      setMo2Instances((prev) => mergeMo2Instances(prev, [instance]));
      setEditMo2InstancePath(instance.instancePath);
      setEditMo2Profile(instance.selectedProfile || instance.profiles[0] || "Default");
      if (instance.customExecutables && instance.customExecutables.length > 0) {
        setEditMo2Executable(instance.customExecutables[0].title);
      }
      setMo2InstanceError(null);
      mo2AppliedKeyRef.current = mo2PathKey(instance.instancePath);
      mo2FailedKeyRef.current = "";
      return instance;
    } catch (err) {
      if (seq !== mo2ResolveSeq.current) return null;
      setMo2InstanceError(mo2ErrorText(err) || t("edit.mo2InstanceInvalid"));
      mo2FailedKeyRef.current = mo2PathKey(path);
      return null;
    } finally {
      if (seq === mo2ResolveSeq.current) setMo2Resolving(false);
    }
  }

  /** Take whatever is typed or picked, keep it in the draft, and validate it.
   *  An invalid path stays visible with an error; profile and executable keep
   *  their previous values so no other instance's settings leak in. */
  async function applyMo2InstancePath(rawPath: string): Promise<void> {
    setEditMo2InstancePath(rawPath);
    const path = rawPath.trim();
    if (!path) {
      mo2AppliedKeyRef.current = "";
      mo2FailedKeyRef.current = "";
      setMo2InstanceError(null);
      return;
    }
    const key = mo2PathKey(path);
    if (key === mo2AppliedKeyRef.current) {
      setMo2InstanceError(null);
      return;
    }
    if (key === mo2FailedKeyRef.current) return;
    if (key === mo2PendingKeyRef.current) return;
    mo2PendingKeyRef.current = key;
    try {
      await resolveMo2Instance(path);
    } finally {
      if (mo2PendingKeyRef.current === key) mo2PendingKeyRef.current = "";
    }
  }

  async function browseMo2Instance(): Promise<void> {
    let picked = "";
    try {
      const selection = await open({
        directory: true,
        multiple: false,
        title: t("edit.mo2BrowseInstance"),
      });
      if (typeof selection === "string") picked = selection;
    } catch (err) {
      setMo2InstanceError(mo2ErrorText(err) || t("edit.mo2InstanceInvalid"));
      return;
    }
    // A cancelled dialog leaves the draft untouched.
    if (!picked) return;
    await applyMo2InstancePath(picked);
  }

  const mo2PreferredPath = editMo2InstancePath.trim();
  const activeMo2Instance = mo2PreferredPath
    ? mo2Instances.find((i) => mo2PathKey(i.instancePath) === mo2PathKey(mo2PreferredPath))
    : mo2Instances[0];

  return {
    mo2Instances,
    mo2InstanceError,
    mo2Resolving,
    activeMo2Instance,
    browseMo2Instance,
    applyMo2InstancePath,
    editMo2LaunchEnabled,
    setEditMo2LaunchEnabled,
    editMo2Profile,
    setEditMo2Profile,
    editMo2Executable,
    setEditMo2Executable,
    editMo2InstancePath,
    setEditMo2InstancePath,
  };
}
