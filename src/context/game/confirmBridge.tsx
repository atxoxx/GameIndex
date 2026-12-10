import { useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConfirmModal } from "../../components/ui/ConfirmModal";
import { LanguageProvider } from "../LanguageContext";
import { GamepadProvider } from "../../hooks/GamepadProvider";

/**
 * Promise-based confirm bridge for non-React callers (context hooks such as
 * `useLaunch`, which cannot render a modal). There is no context-level
 * confirm host in the app — every other surface renders `ConfirmModal`
 * directly — so this bridge lazily mounts a tiny dedicated root (wrapped in
 * the language + gamepad providers `ConfirmModal` reads) the first time a
 * caller asks, and unmounts it once the queue drains.
 *
 * Callers `await requestConfirm({...})`; multiple requests queue FIFO.
 * Loaded via dynamic import from `useLaunch` so the modal machinery stays
 * out of the eager GameContext graph until a launch actually needs it.
 */
export interface ConfirmRequest {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmVariant?: "danger" | "primary";
}

interface QueuedConfirm extends ConfirmRequest {
  resolve: (ok: boolean) => void;
}

const queue: QueuedConfirm[] = [];
let active: QueuedConfirm | null = null;
let root: Root | null = null;
let hostEl: HTMLDivElement | null = null;
let listeners = new Set<() => void>();
let version = 0;

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function Host() {
  // Re-render when the bridge notifies (a request became active / resolved).
  useSyncExternalStore(subscribe, () => version, () => 0);
  if (!active) return null;
  const current = active;
  return (
    <ConfirmModal
      open
      title={current.title}
      message={current.message}
      confirmLabel={current.confirmLabel}
      cancelLabel={current.cancelLabel}
      confirmVariant={current.confirmVariant}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  );
}

function settle(ok: boolean) {
  const current = active;
  active = queue.shift() ?? null;
  current?.resolve(ok);
  notify();
  if (!active) unmountHost();
}

function ensureHost() {
  if (root || typeof document === "undefined") return;
  hostEl = document.createElement("div");
  hostEl.setAttribute("data-confirm-bridge-host", "");
  document.body.appendChild(hostEl);
  root = createRoot(hostEl);
  root.render(
    <LanguageProvider>
      <GamepadProvider enabled={false}>
        <Host />
      </GamepadProvider>
    </LanguageProvider>,
  );
}

function unmountHost() {
  // Defer a tick so the resolving click finishes before the tree goes away.
  window.setTimeout(() => {
    if (active || queue.length > 0) return;
    root?.unmount();
    root = null;
    hostEl?.remove();
    hostEl = null;
    listeners = new Set();
  }, 0);
}

export function requestConfirm(request: ConfirmRequest): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const queued: QueuedConfirm = { ...request, resolve };
    if (active) {
      queue.push(queued);
      return;
    }
    active = queued;
    ensureHost();
    notify();
  });
}

export default requestConfirm;
