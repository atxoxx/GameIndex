import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key, language: "en" }),
}));

import { FileSelection, splitFilePath } from "./FileSelection";

const files = [
  { name: "Enshrouded\\Fix Repair\\Game.part01.rar", size: 1000 },
  { name: "Enshrouded/Fix Repair/readme.jpg", size: 200 },
];

describe("FileSelection", () => {
  it("splits Windows and POSIX paths into a filename and folder", () => {
    expect(splitFilePath(files[0].name)).toEqual({
      filename: "Game.part01.rar",
      folder: "Enshrouded/Fix Repair",
    });
    expect(splitFilePath(files[1].name)).toEqual({
      filename: "readme.jpg",
      folder: "Enshrouded/Fix Repair",
    });
    expect(splitFilePath("Game.zip")).toEqual({ filename: "Game.zip", folder: "" });
  });

  it("shows the filename and folder as separate lines", () => {
    render(
      <FileSelection files={files} selectedFiles={new Set([0])} onChange={() => {}} />,
    );

    expect(screen.getByText("Game.part01.rar")).toBeInTheDocument();
    expect(screen.getAllByText("Enshrouded/Fix Repair")).toHaveLength(2);
    expect(screen.getAllByRole("checkbox")[0]).toHaveAccessibleName(files[0].name);
  });

  it("keeps filtering and selection actions working", () => {
    const onChange = vi.fn();
    render(
      <FileSelection files={files} selectedFiles={new Set([0, 1])} onChange={onChange} />,
    );

    fireEvent.change(screen.getByRole("textbox", { name: "downloadFiles.filterAria" }), {
      target: { value: "part01" },
    });
    expect(screen.getByText("Game.part01.rar")).toBeInTheDocument();
    expect(screen.queryByText("readme.jpg")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "downloadFiles.selectMainFiles" }));
    expect(onChange).toHaveBeenLastCalledWith(new Set([0]));

    // With a filter active, the select button acts on the shown rows only.
    fireEvent.click(screen.getByRole("button", { name: "downloadFiles.selectShown" }));
    expect(onChange).toHaveBeenLastCalledWith(new Set([0]));

    fireEvent.click(screen.getByRole("button", { name: "common.clear" }));
    expect(onChange).toHaveBeenLastCalledWith(new Set());
  });

  it("toggles individual files from the row checkbox", () => {
    const onChange = vi.fn();
    render(
      <FileSelection files={files} selectedFiles={new Set([0])} onChange={onChange} />,
    );

    fireEvent.click(screen.getAllByRole("checkbox")[1]);
    expect(onChange).toHaveBeenCalledWith(new Set([0, 1]));
  });
});
