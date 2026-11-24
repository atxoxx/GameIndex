import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Counts how often the lazy chunk factory runs. The Electron assertion below
// depends on running before the first successful lazy render, so keep it first
// in the file.
const importSpy = vi.hoisted(() => vi.fn());

vi.mock("./ResizeHandles", () => {
  importSpy();
  return { default: () => <div data-testid="resize-handles" /> };
});

import ResizeHandlesGate, { isElectronHost } from "./ResizeHandlesGate";

describe("ResizeHandlesGate", () => {
  afterEach(() => {
    delete (window as { __giBridge?: unknown }).__giBridge;
  });

  it("detects the Electron preload bridge", () => {
    expect(isElectronHost(window)).toBe(false);

    (window as { __giBridge?: unknown }).__giBridge = {};
    expect(isElectronHost(window)).toBe(true);

    const fakeWindow = { __giBridge: { ipc: {} } } as unknown as Window;
    expect(isElectronHost(fakeWindow)).toBe(true);
    expect(isElectronHost(null)).toBe(false);
  });

  it("mounts nothing and never imports the handles in Electron", () => {
    (window as { __giBridge?: unknown }).__giBridge = {};

    const { container } = render(<ResizeHandlesGate />);

    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId("resize-handles")).toBeNull();
    expect(importSpy).not.toHaveBeenCalled();
  });

  it("keeps a layout-safe fallback before the Tauri handles chunk resolves", async () => {
    const { container } = render(<ResizeHandlesGate />);

    // The placeholder is a real resize container (fixed, pointer-events:none),
    // not a bare null fallback, so it cannot shift focus or layout.
    expect(container.querySelector(".window-resize-container")).not.toBeNull();

    await waitFor(() =>
      expect(screen.getByTestId("resize-handles")).toBeInTheDocument(),
    );
    expect(importSpy).toHaveBeenCalledTimes(1);
  });
});
