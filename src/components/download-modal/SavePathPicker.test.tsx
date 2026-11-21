import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LanguageProvider } from "../../context/LanguageContext";
import { SavePathPicker } from "./SavePathPicker";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

const GB = 1024 ** 3;
const FREE_BYTES = 100 * GB;

function renderPicker(
  props: Partial<React.ComponentProps<typeof SavePathPicker>> = {},
) {
  return render(
    <LanguageProvider>
      <SavePathPicker
        savePath={null}
        gameName="Skyrim"
        onPickPath={() => {}}
        {...props}
      />
    </LanguageProvider>,
  );
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation((command: string) => {
    if (command === "disk_usage") {
      return Promise.resolve({
        total: 500 * GB,
        free: FREE_BYTES,
        available: FREE_BYTES,
      });
    }
    // LanguageProvider asks the backend for the persisted language.
    return Promise.resolve(null);
  });
});

describe("SavePathPicker", () => {
  it("shows the resolved game subfolder and reports the toggle change", () => {
    const onToggleSubfolder = vi.fn();
    renderPicker({
      savePath: "D:/Games",
      createSubfolder: true,
      onToggleSubfolder,
    });

    expect(screen.getByText("Saving to")).toBeInTheDocument();
    expect(screen.getByText(/D:[\\/]Games[\\/]Skyrim/)).toBeInTheDocument();

    const toggle = screen.getByRole("checkbox");
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(onToggleSubfolder).toHaveBeenCalledWith(false);
  });

  it("uses the base folder when the subfolder is disabled", () => {
    renderPicker({ savePath: "D:/Games", createSubfolder: false });

    expect(screen.getByText(/^D:[\\/]Games$/)).toBeInTheDocument();
    expect(
      screen.queryByText(/D:[\\/]Games[\\/]Skyrim/),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox")).not.toBeChecked();
  });

  it("shows needed and free space for the picked folder", async () => {
    renderPicker({ savePath: "C:/Games", requiredBytes: 62.4 * GB });

    expect(
      await screen.findByText("62.4 GB needed · 100 GB free"),
    ).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("disk_usage", {
      path: "C:/Games",
    });
  });

  it("warns when the folder does not have enough free space", async () => {
    renderPicker({ savePath: "C:/Games", requiredBytes: 120 * GB });

    const summary = await screen.findByText("120 GB needed · 100 GB free");
    expect(summary).toBeInTheDocument();
    expect(
      screen.getByText("Not enough free space — 20.0 GB more needed"),
    ).toBeInTheDocument();
    expect(summary).toHaveClass("dl-disk-space", "is-low");
  });

  it("shows the placeholder when no folder has been picked", () => {
    renderPicker({ savePath: null });

    expect(screen.getByText(/No folder selected/)).toBeInTheDocument();
    expect(screen.queryByText("Saving to")).not.toBeInTheDocument();
    expect(invokeMock).not.toHaveBeenCalledWith("disk_usage", expect.anything());
  });
});
