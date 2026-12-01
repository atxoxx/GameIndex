import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ExportModal } from "./ExportModal";

const { saveExportFile, copyExportContent, showToast } = vi.hoisted(() => ({
  saveExportFile: vi.fn(async () => ({ saved: true, name: "export.md" })),
  copyExportContent: vi.fn(async () => true),
  showToast: vi.fn(),
}));

vi.mock("../../export/save", () => ({ saveExportFile, copyExportContent }));
vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));
vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast }),
}));
vi.mock("../../utils/soundEffects", () => ({ playActionSound: vi.fn() }));

function renderModal(overrides: Partial<Parameters<typeof ExportModal>[0]> = {}) {
  const onBuild = vi.fn(() => "content");
  const onClose = vi.fn();
  render(
    <ExportModal
      open
      onClose={onClose}
      title="Export games"
      filenameBase="gameindex_library_2026-01-05"
      count={2}
      onBuild={onBuild}
      {...overrides}
    />,
  );
  return { onBuild, onClose };
}

describe("ExportModal", () => {
  beforeEach(() => {
    saveExportFile.mockClear();
    copyExportContent.mockClear();
    showToast.mockClear();
  });

  it("renders nothing while closed", () => {
    const { container } = render(
      <ExportModal open={false} onClose={vi.fn()} title="Export" onBuild={() => ""} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("starts on the requested format and shows every common format", () => {
    renderModal({ defaultFormat: "csv" });
    const radios = screen.getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      "export.format.json",
      "export.format.csv",
      "export.format.markdown",
      "export.format.html",
      "export.format.text",
    ]);
    expect(screen.getByRole("radio", { name: "export.format.csv" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByLabelText("export.filename")).toHaveValue(
      "gameindex_library_2026-01-05",
    );
  });

  it("follows the selected format for the suffix and the content", async () => {
    const { onBuild, onClose } = renderModal();
    fireEvent.click(screen.getByRole("radio", { name: "export.format.markdown" }));
    expect(screen.getByText(".md")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "export.button" }));
    await waitFor(() => expect(onBuild).toHaveBeenCalledWith("markdown"));
    expect(saveExportFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filenameBase: "gameindex_library_2026-01-05",
        format: "markdown",
        content: "content",
      }),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("copies instead of saving when Copy is used", async () => {
    const { onBuild, onClose } = renderModal({ defaultFormat: "json" });
    fireEvent.click(screen.getByRole("button", { name: "export.copy" }));
    await waitFor(() => expect(onBuild).toHaveBeenCalledWith("json"));
    expect(copyExportContent).toHaveBeenCalledWith("content");
    expect(saveExportFile).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("blocks both actions when the surface reports zero items", () => {
    renderModal({ count: 0 });
    expect(screen.getByRole("button", { name: "export.button" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "export.copy" })).toBeDisabled();
  });

  it("shows a live preview of the content for the active format", async () => {
    const onBuild = vi.fn((format: string) => `preview:${format}`);
    render(
      <ExportModal
        open
        onClose={vi.fn()}
        title="Export"
        onBuild={onBuild}
      />,
    );
    expect(await screen.findByText("preview:json")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "export.format.markdown" }));
    expect(await screen.findByText("preview:markdown")).toBeInTheDocument();
  });

  it("re-renders the option controls for the active format", () => {
    const renderOptions = vi.fn(() => null);
    renderModal({ renderOptions, defaultFormat: "json" });
    expect(renderOptions).toHaveBeenLastCalledWith("json");
    fireEvent.click(screen.getByRole("radio", { name: "export.format.html" }));
    expect(renderOptions).toHaveBeenLastCalledWith("html");
  });
});
