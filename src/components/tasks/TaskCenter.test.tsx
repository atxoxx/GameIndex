import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TaskCenter from "./TaskCenter";
import { resetTasksForTest, startTask } from "../../state/taskStore";

const navigate = vi.fn();
const showToast = vi.fn();

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
}));

vi.mock("../../context/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string) => key,
    language: "en",
  }),
}));

vi.mock("../../context/ToastContext", () => ({
  useToast: () => ({ showToast }),
}));

vi.mock("../../hooks/useCopyToClipboard", () => ({
  useCopyToClipboard: () => vi.fn(async () => true),
}));

function openLedger() {
  fireEvent.click(screen.getByRole("button", { name: "tasks.open" }));
  fireEvent.click(screen.getByRole("button", { name: "entryDetail.details" }));
  return screen.getByRole("dialog", { name: "entryDetail.taskTitle" });
}

beforeEach(() => {
  resetTasksForTest();
  navigate.mockReset();
  showToast.mockReset();
});

describe("TaskCenter", () => {
  it("lists every task with facts and lifecycle timeline", () => {
    const handle = startTask({
      area: "store-sync",
      title: "Sync Steam library",
      total: 10,
      link: { to: "/settings/integrations", label: "entryDetail.openIntegrations" },
    });
    handle.update({ completed: 4, detail: "Half-Life 2" });
    handle.fail("backend unavailable");
    startTask({ area: "metadata", title: "Metadata refresh" });

    render(<TaskCenter />);
    const ledger = openLedger();

    expect(within(ledger).getByText("Sync Steam library")).toBeTruthy();
    expect(within(ledger).getByText("Metadata refresh")).toBeTruthy();
    expect(within(ledger).getByText("backend unavailable")).toBeTruthy();
    expect(within(ledger).getAllByText("entryDetail.event.started")).toHaveLength(2);
    expect(within(ledger).getByText("entryDetail.event.failed")).toBeTruthy();
    expect(
      within(ledger).getByRole("button", { name: "entryDetail.openIntegrations" }),
    ).toBeTruthy();
  });

  it("retries a failed task from the dialog", () => {
    const onRetry = vi.fn();
    const handle = startTask({
      area: "store-sync",
      title: "Sync Steam library",
      onRetry,
    });
    handle.fail("backend unavailable");

    render(<TaskCenter />);
    const ledger = openLedger();

    fireEvent.click(within(ledger).getByRole("button", { name: "entryDetail.retry" }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    // One-shot: the retried row no longer offers the action.
    expect(
      within(ledger).queryByRole("button", { name: "entryDetail.retry" }),
    ).toBeNull();
  });

  it("hides retry when the producer registered no handler", () => {
    const handle = startTask({ area: "metadata", title: "Metadata refresh" });
    handle.fail("boom");

    render(<TaskCenter />);
    const ledger = openLedger();

    expect(
      within(ledger).queryByRole("button", { name: "entryDetail.retry" }),
    ).toBeNull();
  });

  it("keeps dismiss disabled while the task is still running", () => {
    startTask({ area: "metadata", title: "Metadata refresh" });

    render(<TaskCenter />);
    const ledger = openLedger();

    expect(
      within(ledger).getByRole("button", { name: "entryDetail.dismiss" }),
    ).toBeDisabled();
  });

  it("disables the global details button when there is no activity", () => {
    render(<TaskCenter />);
    fireEvent.click(screen.getByRole("button", { name: "tasks.open" }));

    expect(
      screen.getByRole("button", { name: "entryDetail.details" }),
    ).toBeDisabled();
  });
});
