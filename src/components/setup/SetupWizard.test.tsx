import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  open: true,
  closeWizard: vi.fn(),
  finishWizard: vi.fn(),
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock("../../context/SetupWizardContext", () => ({
  useSetupWizard: () => ({
    isOpen: h.open,
    closeWizard: h.closeWizard,
    finishWizard: h.finishWizard,
  }),
}));
vi.mock("../../hooks/GamepadProvider", () => ({
  GamepadProvider: ({ children }: { children: unknown }) => children,
}));
vi.mock("./setupSteps", () => ({
  SETUP_STEPS: [
    {
      id: "first",
      titleKey: "setup.first",
      descKey: "setup.first.desc",
      icon: () => null,
      Component: () => <p>first step</p>,
    },
  ],
}));

import SetupWizard from "./SetupWizard";

describe("SetupWizard focus lifecycle", () => {
  beforeEach(() => {
    h.open = true;
    h.closeWizard.mockReset();
    h.finishWizard.mockReset();
  });

  afterEach(() => cleanup());

  it("focuses the panel, closes on Escape and restores focus after unmount", () => {
    const { rerender } = render(<button type="button">Open settings</button>);
    const trigger = screen.getByRole("button", { name: "Open settings" });
    trigger.focus();

    rerender(
      <>
        <button type="button">Open settings</button>
        <SetupWizard />
      </>,
    );

    const panel = screen.getByRole("dialog").querySelector<HTMLElement>(
      ".setup-wizard__panel",
    );
    expect(panel).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(h.closeWizard).toHaveBeenCalledOnce();

    h.open = false;
    rerender(
      <>
        <button type="button">Open settings</button>
        <SetupWizard />
      </>,
    );

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("renders no dialog while closed", () => {
    h.open = false;
    render(<SetupWizard />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
