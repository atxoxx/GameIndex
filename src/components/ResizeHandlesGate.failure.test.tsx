import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./ResizeHandles", () => {
  throw new Error("simulated resize-handle chunk failure");
});

import ResizeHandlesGate from "./ResizeHandlesGate";

describe("ResizeHandlesGate chunk failure", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the shell alive when the optional handles chunk cannot load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { container } = render(<ResizeHandlesGate />);

    // The layout-safe placeholder is replaced by the no-op fallback, not by a
    // crashed tree.
    await waitFor(() =>
      expect(container.querySelector(".window-resize-container")).toBeNull(),
    );
    expect(warn).toHaveBeenCalledWith(
      "Resize-handle chunk could not be loaded:",
      expect.any(Error),
    );
  });
});
