import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => null),
  showToast: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast: mocks.showToast }),
}));

import WebGamesCreateButton from "./WebGamesCreateButton";

describe("WebGamesCreateButton", () => {
  it("opens the Spawn creator through the dedicated command", async () => {
    render(<WebGamesCreateButton source="spawn" />);

    fireEvent.click(screen.getByRole("button", { name: /createGame/ }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("open_webgame_creator", {
        source: "spawn",
      }),
    );
  });
});
